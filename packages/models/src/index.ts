// Uuli's local models: text embeddings for meaning search, Whisper for speech to text, and the
// reaction, moment and question models. All run on this Mac from files bundled in the app
// (packages/models/assets, fetched once by scripts/fetch-models.mjs). Nothing is downloaded at
// run time and nothing leaves the Mac.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { env, pipeline } from '@huggingface/transformers';
import { uuliVoiceFiles } from './voice.ts';
import { EMBEDDERS, embedderName, embedderSpec, onEmbedderChange, onScale } from './scale.ts';
import { eachAlone } from './alone.ts';
import { letGoOfWordList, lightenTokenizers, mappedOptions } from './light.ts';
import { runPairHere, type PairAsk, type PairOut } from './pair.ts';
import { loadAskHead, scoreAsk, type AskHead, type AskRead } from './asks.ts';
import { loadLock, releaseHeldBy, underLoadLock } from './load-lock.ts';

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

/** Where the bundled weights live: beside this package, or under the app's resources. */
export function assetsDir(): string {
  const fromEnv = process.env.UULI_RESOURCES
    ? join(process.env.UULI_RESOURCES, 'server', 'packages', 'models', 'assets')
    : null;
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  return join(dirname(fileURLToPath(import.meta.url)), '..', 'assets');
}

let configured = false;
function configure(): void {
  if (configured) return;
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = assetsDir() + '/';
  env.cacheDir = assetsDir();
  configured = true;
}

type FeatureExtractor = (
  texts: string | string[],
  opts: { pooling: 'mean' | 'cls'; normalize: boolean }
) => Promise<{ data: Float32Array; dims: number[] }>;

let extractor: Promise<FeatureExtractor> | null = null;

function getExtractor(): Promise<FeatureExtractor> {
  configure();
  lightenTokenizers();
  const model = embedderSpec().model;
  // One load at a time in the process, across every thread (`load-lock.ts`).
  extractor ??= underLoadLock(() =>
    pipeline('feature-extraction', model, {
      dtype: 'q8',
      ...mappedOptions(model)
    })
  ).then((fe) => {
    letGoOfWordList(fe.tokenizer);
    return fe;
  }) as unknown as Promise<FeatureExtractor>;
  return extractor;
}

// A new model: what was loaded and remembered for the old one goes.
onEmbedderChange(() => {
  extractor = null;
  recent.clear();
  if (thread) {
    const old = thread;
    thread = null;
    for (const p of waiting.values()) p.reject(new Error('embed: the model changed'));
    waiting.clear();
    void old.terminate();
  }
});

type Embedder = (texts: string[], opts: { query?: boolean }) => Promise<number[][]>;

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
export async function embed(texts: string[], opts: { query?: boolean } = {}): Promise<number[][]> {
  if (texts.length === 0) return [];
  if (embedder) return embedder(texts, opts);
  // node --test sets NODE_TEST_CONTEXT in every test file's process. Refusing there, before any
  // weights load, keeps every test off the model, with or without weights on this Mac.
  if (process.env.NODE_TEST_CONTEXT) {
    throw new Error('embed runs no model under a test: set a fake with useEmbedder first');
  }
  const spec = embedderSpec();
  const inputs = texts.map((t) =>
    `${opts.query ? spec.query : spec.passage}${t}`.slice(0, EMBED_CHARS)
  );
  const out: (number[] | undefined)[] = inputs.map((t) => remembered(t));
  const missing = [...new Set(inputs.filter((_, i) => !out[i]))];
  const fresh = new Map<string, number[]>();
  const BATCH = 32;
  for (let i = 0; i < missing.length; i += BATCH) {
    const batch = missing.slice(i, i + BATCH);
    const res = await embedBatch(batch);
    const [n, d] = res.dims;
    for (let r = 0; r < n; r++) {
      const v = res.data.slice(r * d, (r + 1) * d);
      remember(batch[r], v);
      fresh.set(batch[r], Array.from(v));
    }
  }
  return inputs.map((t, i) => out[i] ?? fresh.get(t)!);
}

// The vectors of the last texts embedded, by the exact text the model read. A run embeds each
// page, search, commit and prompt for its topics, then the same text again as a passage; this
// gives the second its vector without the model. Float32, about 1.5 KB each.
const KEEP_VECTORS = 20_000;
const recent = new Map<string, Float32Array>();

function remembered(text: string): number[] | undefined {
  const v = recent.get(text);
  return v ? Array.from(v) : undefined;
}

function remember(text: string, v: Float32Array): void {
  recent.delete(text);
  recent.set(text, v);
  if (recent.size > KEEP_VECTORS) recent.delete(recent.keys().next().value!);
}

// The model runs on a thread of its own (`embed-worker.ts`): a batch holds the thread it runs on
// until it is done, so on the server's thread every request would wait behind it. If the thread
// cannot start, the model runs here, so meaning search never stops working.
type Batch = { data: Float32Array; dims: number[] };
type Reply = { id: number; data?: Float32Array; dims?: number[]; error?: string };

let thread: Worker | null = null;
let threadFailed = false;
let nextId = 0;
const waiting = new Map<number, { resolve: (b: Batch) => void; reject: (e: Error) => void }>();

function embedThread(): Worker | null {
  if (thread || threadFailed) return thread;
  const here = fileURLToPath(import.meta.url);
  // In development this file is TypeScript; in the app it was staged as JavaScript beside it.
  const file = join(dirname(here), here.endsWith('.ts') ? 'embed-worker.ts' : 'embed-worker.js');
  if (!existsSync(file)) {
    threadFailed = true;
    return null;
  }
  const spec = embedderSpec();
  const w = new Worker(file, {
    workerData: { assets: assetsDir(), model: spec.model, pooling: spec.pooling, loadLock },
    // A thread inherits the process's flags, and `--input-type` is refused for a file.
    execArgv: process.execArgv.filter((a) => !a.startsWith('--input-type'))
  });
  w.on('message', (m: Reply) => {
    const p = waiting.get(m.id);
    if (!p) return;
    waiting.delete(m.id);
    if (!waiting.size) w.unref();
    if (m.error || !m.data || !m.dims) p.reject(new Error(m.error ?? 'embed: no answer'));
    else p.resolve({ data: m.data, dims: m.dims });
  });
  const fail = (e: Error) => {
    // The thread is gone: what it was asked fails, and from here the model runs on this thread.
    console.error('uuli: the embedding thread stopped, embedding on the main thread', e);
    threadFailed = true;
    thread = null;
    for (const p of waiting.values()) p.reject(e);
    waiting.clear();
  };
  w.on('error', fail);
  const id = w.threadId;
  w.on('exit', (code) => {
    // A thread stopped while it loaded a model gives the load lock back.
    releaseHeldBy(id);
    if (thread === w) fail(new Error(`embedding thread exited with ${code}`));
  });
  // Idle, it never keeps the process alive; while a batch is out, it does.
  w.unref();
  thread = w;
  return w;
}

async function embedBatch(batch: string[]): Promise<Batch> {
  const w = embedThread();
  if (!w) return eachAlone(await getExtractor(), batch, embedderSpec().pooling);
  const id = nextId++;
  const done = new Promise<Batch>((resolve, reject) => waiting.set(id, { resolve, reject }));
  w.ref();
  w.postMessage({ id, texts: batch });
  try {
    return await done;
  } catch (e) {
    // The thread died under this batch: it runs here instead. A model error is thrown as before.
    if (!threadFailed) throw e;
    return embedBatch(batch);
  }
}

export async function embedOne(text: string, opts: { query?: boolean } = {}): Promise<number[]> {
  const [v] = await embed([text], opts);
  return v;
}

type Transcriber = (
  audio: Float32Array,
  opts?: Record<string, unknown>
) => Promise<{ text: string } | { text: string }[]>;

let transcriber: Promise<Transcriber> | null = null;

/** Transcribe 16 kHz mono samples to text, on this Mac, on the models' thread. */
export async function transcribe(samples: Float32Array): Promise<string> {
  const w = modelThread();
  if (w) {
    try {
      // A copy of its own moves to the thread, so the caller keeps its samples.
      const copy = Float32Array.from(samples);
      const r = await askModelThread(
        w,
        { kind: 'transcribe', samples: copy, model: WHISPER_MODEL },
        [copy.buffer]
      );
      return String(r.text ?? '').trim();
    } catch (e) {
      if (!modelThreadFailed) throw e;
    }
  }
  configure();
  transcriber ??= underLoadLock(() =>
    pipeline('automatic-speech-recognition', WHISPER_MODEL, {
      dtype: { encoder_model: 'fp32', decoder_model_merged: 'q8' }
    })
  ) as unknown as Promise<Transcriber>;
  const run = await transcriber;
  const res = await run(samples, { chunk_length_s: 30, stride_length_s: 5 });
  const text = Array.isArray(res) ? res.map((r) => r.text).join(' ') : res.text;
  return text.trim();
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

// The reaction, moment and heads models and Whisper run on a thread of their own
// (`model-worker.ts`): ONNX Runtime holds the thread it runs on, so on the server's thread every
// request would wait behind a model call or a model loading. If the thread cannot start or dies,
// they run on the calling thread, so nothing stops working.
type ModelAsk =
  { kind: 'pair'; ask: PairAsk } | { kind: 'transcribe'; samples: Float32Array; model: string };
type ModelReply = { id: number; out?: PairOut; text?: string; error?: string };

let modelWorker: Worker | null = null;
let modelThreadFailed = false;
let nextModelId = 0;
const modelWaiting = new Map<
  number,
  { resolve: (r: ModelReply) => void; reject: (e: Error) => void }
>();

function modelThread(): Worker | null {
  if (modelWorker || modelThreadFailed) return modelWorker;
  const here = fileURLToPath(import.meta.url);
  // In development this file is TypeScript; in the app it was staged as JavaScript beside it.
  const file = join(dirname(here), here.endsWith('.ts') ? 'model-worker.ts' : 'model-worker.js');
  if (!existsSync(file)) {
    modelThreadFailed = true;
    return null;
  }
  const w = new Worker(file, {
    workerData: { assets: assetsDir(), loadLock },
    execArgv: process.execArgv.filter((a) => !a.startsWith('--input-type'))
  });
  w.on('message', (m: ModelReply) => {
    const p = modelWaiting.get(m.id);
    if (!p) return;
    modelWaiting.delete(m.id);
    if (!modelWaiting.size) w.unref();
    if (m.error) p.reject(new Error(m.error));
    else p.resolve(m);
  });
  const fail = (e: Error) => {
    console.error('uuli: the models thread stopped, running the models on the main thread', e);
    modelThreadFailed = true;
    modelWorker = null;
    for (const p of modelWaiting.values()) p.reject(e);
    modelWaiting.clear();
  };
  w.on('error', fail);
  const id = w.threadId;
  w.on('exit', (code) => {
    releaseHeldBy(id);
    if (modelWorker === w) fail(new Error(`models thread exited with ${code}`));
  });
  w.unref();
  modelWorker = w;
  return w;
}

function askModelThread(
  w: Worker,
  ask: ModelAsk,
  transfer: ArrayBuffer[] = []
): Promise<ModelReply> {
  const id = nextModelId++;
  const done = new Promise<ModelReply>((resolve, reject) =>
    modelWaiting.set(id, { resolve, reject })
  );
  w.ref();
  w.postMessage({ id, ...ask }, transfer);
  return done;
}

/** One ask of a fine-tuned model, on the models' thread, or here when it cannot run there. */
async function runPair(ask: PairAsk): Promise<PairOut> {
  const w = modelThread();
  if (w) {
    try {
      return (await askModelThread(w, { kind: 'pair', ask })).out!;
    } catch (e) {
      // A model error is thrown as before; a thread that died hands the ask to this one.
      if (!modelThreadFailed) throw e;
    }
  }
  configure();
  return runPairHere(ask);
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
