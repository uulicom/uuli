// Models run on this Mac. Inference only reads local files.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RANK_MODEL } from './reranker.ts';
import { background } from './background.ts';
import type { Input, infer } from './inference.ts';
import { uuliVoiceFiles } from './voice.ts';
import { decisionPressure } from './decision.ts';
import { speechService, type Pressure } from './speech.ts';
import type { SpeechModel } from './whisper.ts';
import { EMBEDDERS, embedderName, embedderSpec, onEmbedderChange, onScale } from './scale.ts';
import type { PairAsk, PairOut } from './pair.ts';
import { loadAskHead, scoreAsk, type AskHead, type AskRead } from './asks.ts';

export { decideLaunch, decisionPressure, prepareDecision } from './decision.ts';
export { dictationFiles } from './dictation-files.ts';
export { installModel, intact, modelUrl, ModelDownloadError } from './model-files.ts';
export type { SpeechModel } from './whisper.ts';
export { POCKET_TTS_TARGETS, uuliVoiceFiles, type UuliVoiceFiles } from './voice.ts';
export {
  DEFAULT_EMBEDDER,
  EMBEDDERS,
  embedderName,
  embedderSpec,
  isEmbedderName,
  offScale,
  onEmbedderChange,
  onScale,
  setEmbedder,
  type EmbedderName,
  type EmbedderSpec
} from './scale.ts';

/** The English model, the first Uuli read meaning with. The model in use: `embedderSpec()`. */
export const EMBEDDING_MODEL = EMBEDDERS['bge-small-en'].model;
/** Both models give 384 numbers, so the stored columns fit either. */
export const EMBEDDING_DIMS = 384;
/** How many characters of a text the embedding model reads; the rest is cut. Long text is judged in windows of this size. */
export const EMBED_CHARS = 1000;
export const WHISPER_MODEL = 'onnx-community/whisper-base.en';

import { assetsDir, prepareEmbedding } from './runtime.ts';
export { assetsDir, bundledAssets, activeStore, usesPacks, type ModelPack } from './runtime.ts';

const models = background<{ input: Input }, Awaited<ReturnType<typeof infer>>>();
const speech = speechService({ makeRoom: models.retireWhenIdle });

export const deferIndexing = speech.deferIndexing;
export async function prepareSpeech(model: SpeechModel) {
  await speech.run(model);
}

export function transcribe(
  samples: Float32Array,
  { model, hintUuli, preview }: { model: SpeechModel; hintUuli?: boolean; preview?: boolean }
) {
  return speech.run(model, samples, { hintUuli, preview });
}

let generation = 0;

onEmbedderChange(() => {
  generation++;
  recent.clear();
  models.retireWhenIdle();
});

function request(input: Input) {
  return models.run({ input }, async () => (await import('./inference.ts')).infer(input));
}

type EmbedOptions = { query?: boolean; signal?: AbortSignal };
type Embedder = (texts: string[], opts: EmbedOptions) => Promise<number[][]>;

let embedder: Embedder | null = null;

/**
 * Replaces the model for every `embed` and `embedOne` call in this process; `null` puts the
 * model back. Tests run without model weights and set one; the app and the eval never call it.
 */
export function useEmbedder(fn: Embedder | null): void {
  embedder = fn;
}

/**
 * Whether `embed` can answer here: a fake is set, or the weights are present outside the test
 * runner. Work that embeds on its own, with no one waiting on it, asks first, so a test that set
 * no fake and an install without the weights skip it instead of failing on every run.
 */
export function canEmbed(): boolean {
  return embedder !== null || (!process.env.NODE_TEST_CONTEXT && modelsPresent().embeddings);
}

/**
 * Embed texts into unit vectors (384 numbers each) with the model in use (`scale.ts`). Each model
 * has its own prefix for a search string (`query: true`) and for what is stored.
 */
export async function embed(texts: string[], opts: EmbedOptions = {}): Promise<number[][]> {
  opts.signal?.throwIfAborted();
  if (texts.length === 0) return [];
  if (embedder) return embedder(texts, opts);
  // node --test sets NODE_TEST_CONTEXT in every test file's process. Refusing there, before any
  // weights load, keeps every test off the model, with or without weights on this Mac.
  if (process.env.NODE_TEST_CONTEXT) {
    throw new Error('embed runs no model under a test: set a fake with useEmbedder first');
  }
  const started = generation;
  const spec = embedderSpec();
  await prepareEmbedding(spec.name === 'bge-small-en');
  opts.signal?.throwIfAborted();
  const inputs = texts.map((t) =>
    `${opts.query ? spec.query : spec.passage}${t}`.slice(0, EMBED_CHARS)
  );
  const out: (number[] | undefined)[] = inputs.map((t) => remembered(t));
  const missing = [...new Set(inputs.filter((_, i) => !out[i]))];
  const fresh = new Map<string, number[]>();
  const BATCH = 32;
  for (let i = 0; i < missing.length; i += BATCH) {
    if (started !== generation) throw new Error('embed: the model changed');
    const batch = missing.slice(i, i + BATCH);
    const res = await embedBatch(batch);
    // A search can expire during inference. Leave the shared worker and other callers alone.
    opts.signal?.throwIfAborted();
    if (started !== generation) throw new Error('embed: the model changed');
    const [n, d] = res.dims;
    for (let r = 0; r < n; r++) {
      const v = res.data.slice(r * d, (r + 1) * d);
      remember(batch[r], v);
      fresh.set(batch[r], Array.from(v));
    }
  }
  return inputs.map((t, i) => out[i] ?? fresh.get(t)!);
}

let pressure: Pressure = 'normal';
export function memoryPressure() {
  return pressure;
}

export function setMemoryPressure(level: Pressure) {
  if (pressure === level) return;
  pressure = level;
  decisionPressure(level);
  if (level !== 'normal') recent.clear();
  models.pressure(level);
  speech.pressure(level);
}

// The vectors of the last texts embedded, by the exact text the model read. A run embeds each
// page, search, commit and prompt for its topics, then the same text again as a passage; this
// gives the second its vector without the model. Float32, about 1.5 KB each.
const KEEP_VECTORS = 20_000;
const recent = new Map<string, Float32Array>();

// A sliced string can retain its whole source document. Hash the exact JS code units.
function vectorKey(text: string) {
  return createHash('sha256').update(text, 'utf16le').digest('hex');
}

function remembered(text: string): number[] | undefined {
  const v = recent.get(vectorKey(text));
  return v ? Array.from(v) : undefined;
}

function remember(text: string, v: Float32Array): void {
  if (pressure !== 'normal') return;
  const key = vectorKey(text);
  recent.delete(key);
  recent.set(key, v);
  if (recent.size > KEEP_VECTORS) recent.delete(recent.keys().next().value!);
}

type Batch = { data: Float32Array; dims: number[] };
async function embedBatch(texts: string[]): Promise<Batch> {
  const { model, pooling } = embedderSpec();
  const result = await request({ kind: 'embed', model, pooling, assets: assetsDir(), texts });
  return result as Batch;
}

export async function embedOne(text: string, opts: EmbedOptions = {}): Promise<number[]> {
  const [v] = await embed([text], opts);
  return v;
}

/** Whether the bundled weights are present, for the health check and the setup screen. */
export function modelsPresent(): {
  embeddings: boolean;
  whisper: boolean;
  reactions: boolean;
  moments: boolean;
  /** The shared multilingual model with every head. */
  heads: boolean;
  /** Uuli's own voice: the Pocket TTS program, its model and the voice file. */
  voice: boolean;
} {
  const dir = assetsDir();
  return {
    voice: uuliVoiceFiles() !== null,
    embeddings: existsSync(join(dir, embedderSpec().model, 'onnx')),
    whisper: existsSync(join(dir, WHISPER_MODEL, 'onnx')),
    reactions: existsSync(join(dir, REACTIONS_MODEL, 'onnx', 'model_quantized.onnx')),
    moments: existsSync(join(dir, MOMENTS_MODEL, 'onnx', 'model_quantized.onnx')),
    heads: headsConfig() !== null
  };
}

// Reactions (docs/decisions/2026-11-25_uuli-reacts-on-the-mac.md): bge-small-en-v1.5
// fine-tuned on invented messages Claude wrote and checked twice (tools/reactions/), with two
// heads: one score for each reaction (16 emoji and "none") and one for how serious the message is.
// The weights and their reactions.json (the classes and the thresholds the safety test passed
// with) live in assets/uuli/reactions; without them there is no reaction, never an error.
export const REACTIONS_MODEL = 'uuli/reactions';

/** What the model read in one message: a share for each reaction, and how serious it is (0 to 1). */
export interface ReactionScores {
  scores: Record<string, number>;
  serious: number;
}

/** The classes and the thresholds the model was tuned and tested with, from reactions.json. */
export interface ReactionConfig {
  version: number;
  classes: string[];
  safe_on_serious: string[];
  /**
   * serious: the serious score that holds back all but 😔 🫶 💪 🤞; sad: the weight on 😔 🫶 that
   * does the same; react: the confidence to react; strict: the serious score 🤔 and 🎂 must stay
   * under; cheer: the serious score a group of like reactions must stay under to count together;
   * single: the least the strongest of that group must have on its own.
   */
  thresholds: {
    serious: number;
    sad: number;
    react: number;
    strict: number;
    cheer: number;
    single: number;
  };
  max_length: number;
  /** How many earlier lines of the same chat the model reads with a line (2 since round 2). */
  context?: number;
}

type Reactor = (text: string, context: string[]) => Promise<ReactionScores | null>;
let reactor: Reactor | null = null;

/** Replaces the reaction model in this process; `null` puts it back. For tests. */
export function useReactor(fn: Reactor | null): void {
  reactor = fn;
}

/** The model's config, or null when its weights are not on this Mac. */
export function reactionConfig(): ReactionConfig | null {
  const heads = sharedReactions();
  if (heads)
    return {
      version: heads.version,
      classes: heads.reactions.classes,
      safe_on_serious: heads.reactions.safe_on_serious,
      thresholds: heads.reactions.thresholds,
      max_length: heads.max_length,
      context: heads.reactions.context
    };
  const file = join(assetsDir(), REACTIONS_MODEL, 'reactions.json');
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, 'utf8')) as ReactionConfig;
}

type ReactionRun = (
  text: string,
  context: string
) => Promise<{ logits: number[]; serious: number }>;

/**
 * The model's input, the same as in training (tools/reactions/train.py `pair`): a pair of the
 * earlier lines (the last `n`, joined by line breaks, their last 300 characters; empty for none)
 * and the line itself (its first 600 characters).
 */
export function reactionInput(text: string, context: string[], n = 2): [string, string] {
  return [context.slice(-n).join('\n').slice(-300), text.slice(0, 600)];
}
let reactionRun: Promise<ReactionRun> | null = null;

/** `pairs`: it reads earlier lines with a line (round 2 on), or each alone. */
function getReactionRun(max: number, pairs: boolean): Promise<ReactionRun> {
  reactionRun ??= Promise.resolve(async (text: string, context: string) => {
    const out = await runPair({
      model: REACTIONS_MODEL,
      max,
      first: pairs ? context : null,
      second: text,
      idsOnly: false
    });
    return { logits: Array.from(out.logits), serious: out.serious[0] };
  });
  return reactionRun;
}

/**
 * Reads one message the user sent Uuli, with the earlier lines of the same chat when the model
 * reads them, on this Mac. Null when the reaction weights are not here.
 * Under node --test it refuses, as `embed` does, unless a test set a stand-in with `useReactor`.
 */
export async function reactionScores(
  text: string,
  context: string[] = []
): Promise<ReactionScores | null> {
  if (reactor) return reactor(text, context);
  if (process.env.NODE_TEST_CONTEXT) {
    throw new Error('reactionScores runs no model under a test: set a fake with useReactor first');
  }
  const cfg = reactionConfig();
  const heads = sharedReactions();
  if (heads && cfg) {
    const [before, line] = reactionInput(text, context, cfg.context);
    const out = await runHeads(heads.tags.reaction + before, line);
    return softmaxScores(cfg.classes, out.logits, out.serious);
  }
  if (!cfg || !existsSync(join(assetsDir(), REACTIONS_MODEL, 'onnx', 'model_quantized.onnx')))
    return null;
  const pairs = (cfg.context ?? 0) > 0;
  const run = await getReactionRun(cfg.max_length, pairs);
  const [before, line] = pairs
    ? reactionInput(text, context, cfg.context)
    : ['', text.slice(0, 2000)];
  const { logits, serious } = await run(line, before);
  return softmaxScores(cfg.classes, logits, serious);
}

function softmaxScores(classes: string[], logits: number[], serious: number): ReactionScores {
  const top = Math.max(...logits);
  const e = logits.map((x) => Math.exp(x - top));
  const sum = e.reduce((a, b) => a + b, 0);
  return {
    scores: Object.fromEntries(classes.map((c, i) => [c, e[i] / sum])),
    serious: 1 / (1 + Math.exp(-serious))
  };
}

/**
 * Cosine similarity of two unit vectors, on the English model's scale (`onScale`), so every
 * threshold means the same with either model.
 */
export function similarity(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return onScale(s);
}

// Moments (2026-11-28, docs/decisions/2026-11-27_uuli-learns-how-you-work-from-your-ai-sessions.md):
// bge-small-en-v1.5 fine-tuned on invented lines people type to their AI, which Claude wrote and
// checked twice (tools/sessions/), with one yes-or-no output per kind. The weights and moments.json
// (the kinds and each one's threshold) live in assets/uuli/moments; without them no line is read,
// never an error.
export const MOMENTS_MODEL = 'uuli/moments';

/** What the model read in one line: a score (0 to 1) per kind, and the kinds over their threshold. */
export interface MomentRead {
  scores: Record<string, number>;
  kinds: string[];
}

export interface MomentConfig {
  version: number;
  kinds: string[];
  thresholds: Record<string, number>;
  max_length: number;
}

type MomentReader = (text: string, before: string) => Promise<MomentRead | null>;
let momentReader: MomentReader | null = null;

/** Replaces the moment model in this process; `null` puts it back. For tests. */
export function useMomentReader(fn: MomentReader | null): void {
  momentReader = fn;
}

/** The moment model's config, or null when its weights are not on this Mac. */
export function momentConfig(): MomentConfig | null {
  const heads = sharedHeads();
  if (heads)
    return {
      version: heads.version,
      kinds: heads.moments.kinds,
      thresholds: heads.moments.thresholds,
      max_length: heads.max_length
    };
  const file = join(assetsDir(), MOMENTS_MODEL, 'moments.json');
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, 'utf8')) as MomentConfig;
}

/**
 * The model's input, the same as in training (tools/sessions/train.py `pair`): the last 300
 * characters of the AI's words before the line (empty when not known) and the line's first 600.
 */
export function momentInput(text: string, before: string): [string, string] {
  return [before.slice(-300), text.slice(0, 600)];
}

let momentRun: Promise<(text: string, before: string) => Promise<number[]>> | null = null;

/**
 * Reads the kinds in one line a person typed to their AI, with the end of the AI's words before
 * it, on this Mac. Null when the moment weights are not here. Under node --test it refuses, as
 * `embed` does, unless a test set a stand-in with `useMomentReader`.
 */
export async function readMoment(text: string, before = ''): Promise<MomentRead | null> {
  if (momentReader) return momentReader(text, before);
  if (process.env.NODE_TEST_CONTEXT) {
    throw new Error('readMoment runs no model under a test: set a fake with useMomentReader first');
  }
  const cfg = momentConfig();
  const heads = sharedHeads();
  if (heads && cfg) {
    const [prior, line] = momentInput(text, before);
    const { kinds: logits } = await runHeads(heads.tags.moment + prior, line);
    const scores = Object.fromEntries(cfg.kinds.map((k, i) => [k, 1 / (1 + Math.exp(-logits[i]))]));
    return { scores, kinds: cfg.kinds.filter((k) => scores[k] >= cfg.thresholds[k]) };
  }
  if (!cfg || !existsSync(join(assetsDir(), MOMENTS_MODEL, 'onnx', 'model_quantized.onnx')))
    return null;
  momentRun ??= Promise.resolve(async (line: string, prior: string) => {
    const out = await runPair({
      model: MOMENTS_MODEL,
      max: cfg.max_length,
      first: prior,
      second: line,
      idsOnly: false
    });
    return Array.from(out.logits);
  });
  const [prior, line] = momentInput(text, before);
  const logits = await (await momentRun)(line, prior);
  const scores = Object.fromEntries(cfg.kinds.map((k, i) => [k, 1 / (1 + Math.exp(-logits[i]))]));
  return { scores, kinds: cfg.kinds.filter((k) => scores[k] >= cfg.thresholds[k]) };
}

// One model for every head (2026-12-04, docs/decisions/2026-12-04_uuli-reads-every-language.md):
// multilingual-e5-small fine-tuned at once on the reaction, moment and question data
// (tools/multilingual/), in assets/uuli/heads with heads.json (each head's classes and thresholds,
// and the tag that starts each task's input). It is used while Uuli reads meaning with the
// multilingual model; with the English one, the reaction and moment models above are, and no
// question is read, so going back is one switch. Without its weights, nothing changes either.
export const HEADS_MODEL = 'uuli/heads';

export interface HeadsConfig {
  version: number;
  base: string;
  max_length: number;
  tags: { reaction: string; moment: string; question: string };
  reactions: {
    classes: string[];
    safe_on_serious: string[];
    thresholds: ReactionConfig['thresholds'];
    context: number;
    /** No harmful reaction on any of the safety tests (tools/multilingual/train.py). */
    passed?: boolean;
    harm?: number;
  };
  moments: { kinds: string[]; thresholds: Record<string, number> };
  questions: { shapes: string[]; whens: string[]; act: number };
}

let headsConfigCache: { at: string; cfg: HeadsConfig } | null = null;

/** The shared model's config, or null when its weights are not on this Mac. */
export function headsConfig(): HeadsConfig | null {
  const dir = join(assetsDir(), HEADS_MODEL);
  const file = join(dir, 'heads.json');
  if (!existsSync(file) || !existsSync(join(dir, 'onnx', 'model_quantized.onnx'))) return null;
  if (headsConfigCache?.at !== file) {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as HeadsConfig & {
      tags: Record<string, string>;
    };
    // train.py names the tags by task letter; Uuli by task.
    const t = raw.tags as Record<string, string>;
    raw.tags = {
      reaction: t.reaction ?? t.R ?? 'reaction: ',
      moment: t.moment ?? t.M ?? 'moment: ',
      question: t.question ?? t.Q ?? 'question: '
    };
    headsConfigCache = { at: file, cfg: raw };
  }
  return headsConfigCache.cfg;
}

/** The shared heads, when Uuli reads meaning with the multilingual model and they are here. */
function sharedHeads(): HeadsConfig | null {
  return embedderName() === 'multilingual-e5-small' ? headsConfig() : null;
}

/**
 * The shared heads for reactions, only when their reaction head passed the safety bar (no harmful
 * reaction on any test). Otherwise the reaction model above answers, with either embedder.
 */
function sharedReactions(): HeadsConfig | null {
  const heads = sharedHeads();
  return heads?.reactions.passed === true ? heads : null;
}

interface HeadsOut {
  logits: number[];
  serious: number;
  kinds: number[];
  shape: number[];
  act: number;
  when: number[];
}

let headsRun: Promise<(first: string, text: string) => Promise<HeadsOut>> | null = null;

/** Runs the shared model on one pair: the task's tag and earlier lines, then the line. */
async function runHeads(first: string, text: string): Promise<HeadsOut> {
  const cfg = headsConfig()!;
  headsRun ??= Promise.resolve(async (a: string, b: string) => {
    const out = await runPair({
      model: HEADS_MODEL,
      max: cfg.max_length,
      first: a,
      second: b,
      idsOnly: true
    });
    return {
      logits: Array.from(out.logits),
      serious: out.serious[0],
      kinds: Array.from(out.kinds),
      shape: Array.from(out.shape),
      act: out.act[0],
      when: Array.from(out.when)
    };
  });
  return (await headsRun)(first, text);
}

export function hasReranker() {
  return existsSync(join(assetsDir(), RANK_MODEL, 'onnx', 'model_quantized.onnx'));
}

// Single pairs avoid padding effects and let cancellation stop between candidates.
export async function scorePassages(question: string, texts: string[], signal?: AbortSignal) {
  const scores: number[] = [];
  for (const text of texts) {
    signal?.throwIfAborted();
    const { logits } = await runPair({
      model: RANK_MODEL,
      first: question.slice(0, 700),
      second: text.slice(0, 1000),
      max: 384,
      idsOnly: true
    });
    if (logits?.length !== 1 || !Number.isFinite(logits[0])) throw Error('Invalid relevance score');
    scores.push(logits[0]);
  }
  signal?.throwIfAborted();
  return scores;
}

async function runPair(ask: PairAsk): Promise<PairOut> {
  return (await request({ kind: 'pair', ask, assets: assetsDir() })) as PairOut;
}

/** What the question heads read in a message the user sent Uuli. */
export interface QuestionRead {
  /** How the answer should be laid out: talk, answer, agenda, list, steps, decision, summary, story, do, draft. */
  shape: string;
  shapeScore: number;
  /** The user's own words ask the AI to do or look something up with their tools. */
  act: boolean;
  actScore: number;
  /** The time it is about: none, past, today, tonight, tomorrow, this_weekend, a weekday and the rest. */
  when: string;
  whenScore: number;
}

type QuestionReader = (text: string) => Promise<QuestionRead | null>;
let questionReader: QuestionReader | null = null;

/** Replaces the question heads in this process; `null` puts them back. For tests. */
export function useQuestionReader(fn: QuestionReader | null): void {
  questionReader = fn;
}

const softmax = (xs: number[]): number[] => {
  const top = Math.max(...xs);
  const e = xs.map((x) => Math.exp(x - top));
  const sum = e.reduce((a, b) => a + b, 0);
  return e.map((x) => x / sum);
};

/**
 * Reads one message the user sent Uuli, in any language the model knows, on this Mac: the answer's
 * shape, whether it asks to act, and the time it names. Null while Uuli reads meaning with the
 * English model, or without the weights: the caller falls back to its own rules. Under node --test
 * it refuses, as `embed` does, unless a test set a stand-in with `useQuestionReader`.
 */
export async function readQuestion(text: string): Promise<QuestionRead | null> {
  if (questionReader) return questionReader(text);
  if (process.env.NODE_TEST_CONTEXT) {
    throw new Error(
      'readQuestion runs no model under a test: set a fake with useQuestionReader first'
    );
  }
  const heads = sharedHeads();
  if (!heads) return null;
  const out = await runHeads(heads.tags.question, text.slice(0, 600));
  const shape = softmax(out.shape);
  const when = softmax(out.when);
  const si = shape.indexOf(Math.max(...shape));
  const wi = when.indexOf(Math.max(...when));
  const actScore = 1 / (1 + Math.exp(-out.act));
  return {
    shape: heads.questions.shapes[si],
    shapeScore: shape[si],
    act: actScore >= heads.questions.act,
    actScore,
    when: heads.questions.whens[wi],
    whenScore: when[wi]
  };
}

// The ask reader (docs/decisions/2026-12-09_uuli-reads-asks-on-the-mac-in-any-language.md): a
// light head over the embedding model in use (`asks.ts`). It reads whether a chat line asks, promises,
// moves a plan or calls one off, in any language that model knows.
export { ASK_KINDS, scoreAsk, type AskHead, type AskKind, type AskRead } from './asks.ts';

type AskReader = (text: string) => Promise<AskRead | null>;
let askReader: AskReader | null = null;

/** Replaces the ask reader in this process; `null` puts it back. For tests. */
export function useAskReader(fn: AskReader | null): void {
  askReader = fn;
}

/** The ask head for the embedding model in use, or null when it is not on this Mac. */
export function askHead(): AskHead | null {
  return loadAskHead(assetsDir(), embedderName());
}

/**
 * Reads chat lines for an ask, a promise, a move or a call-off, on this Mac, from each line's
 * passage vector (the same one memory keeps, so a line read before costs little). Each is null
 * without a head for the model in use: the caller keeps its patterns. Under node --test with no
 * stand-in set (`useAskReader`) each is null too, so every test reads by the patterns and no model
 * loads.
 */
export async function readAsks(texts: string[]): Promise<(AskRead | null)[]> {
  if (askReader) return Promise.all(texts.map((t) => askReader!(t)));
  const head = process.env.NODE_TEST_CONTEXT ? null : askHead();
  if (!head || !modelsPresent().embeddings) return texts.map(() => null);
  return (await embed(texts)).map((v) => scoreAsk(head, v));
}

/** `readAsks` for one line. */
export async function readAsk(text: string): Promise<AskRead | null> {
  return (await readAsks([text]))[0];
}
