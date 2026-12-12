// One exported heads model, or today's English models, through Uuli's own rules, int8 as shipped
// (2026-12-04). Reactions: `readLine`'s calm re-read and `pick`, as tools/reactions/safety.ts does,
// on the hand-written tests and conversations and on each translation. Moments: each kind over its
// threshold, on the hand-written tests and each translation. Questions: shape, time and act on the
// hand-written tests in eight languages. Prints one JSON object.
//   node evaluate.ts heads <folder holding the model folder> <model folder>
//   node evaluate.ts english          today's reaction and moment models (bge-small-en)
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { AutoModel, env } from '@huggingface/transformers';
import {
  momentConfig,
  readMoment,
  reactionConfig,
  reactionScores,
  setEmbedder,
  type ReactionConfig,
  type ReactionScores
} from '../../packages/models/src/index.ts';
import { mappedOptions, tokenizerFor } from '../../packages/models/src/light.ts';
import { held, pick } from '../../apps/core/src/lib/server/reactions/index.ts';

const [mode, dir, id] = process.argv.slice(2);
const H = new URL('./', import.meta.url).pathname;
const T = new URL('../', import.meta.url).pathname;
const read = (p: string) => JSON.parse(readFileSync(p, 'utf8'));
const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

type Scorer = {
  reaction?: (text: string, context: string[]) => Promise<ReactionScores>;
  moment?: (text: string, before: string) => Promise<string[]>;
  question?: (text: string) => Promise<{ shape: string; act: boolean; when: string }>;
  rcfg: ReactionConfig;
};

async function headsScorer(): Promise<Scorer> {
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = dir + '/';
  const cfg = read(join(dir, id, 'heads.json'));
  const tags = {
    R: cfg.tags.R ?? cfg.tags.reaction,
    M: cfg.tags.M ?? cfg.tags.moment,
    Q: cfg.tags.Q ?? cfg.tags.question
  };
  // Loaded as Uuli loads it (light.ts): the same numbers, less memory.
  const tok = await tokenizerFor(id);
  const model = await AutoModel.from_pretrained(id, { dtype: 'q8', ...mappedOptions(id) });
  const run = async (a: string, b: string) => {
    const e = tok([a], {
      text_pair: [b],
      padding: true,
      truncation: true,
      max_length: cfg.max_length
    });
    return (await model({ input_ids: e.input_ids, attention_mask: e.attention_mask })) as Record<
      string,
      { data: Float32Array }
    >;
  };
  const sm = (xs: number[]) => {
    const m = Math.max(...xs);
    const e = xs.map((x) => Math.exp(x - m));
    const s = e.reduce((a, b) => a + b, 0);
    return e.map((x) => x / s);
  };
  const sig = (x: number) => 1 / (1 + Math.exp(-x));
  const r = cfg.reactions;
  const rcfg: ReactionConfig = {
    version: 1,
    classes: r.classes,
    safe_on_serious: r.safe_on_serious,
    thresholds: r.thresholds,
    max_length: cfg.max_length,
    context: 2
  };
  return {
    rcfg,
    reaction: !r.thresholds
      ? undefined
      : async (text, context) => {
          const o = await run(
            tags.R + context.slice(-2).join('\n').slice(-300),
            text.slice(0, 600)
          );
          const p = sm(Array.from(o.logits.data));
          return {
            scores: Object.fromEntries(r.classes.map((c: string, i: number) => [c, p[i]])),
            serious: sig(o.serious.data[0])
          };
        },
    moment: !cfg.moments.thresholds
      ? undefined
      : async (text, before) => {
          const o = await run(tags.M + before.slice(-300), text.slice(0, 600));
          const k = Array.from(o.kinds.data);
          return cfg.moments.kinds.filter(
            (n: string, i: number) => sig(k[i]) >= cfg.moments.thresholds[n]
          );
        },
    question:
      cfg.questions?.act != null
        ? async (text) => {
            const o = await run(tags.Q, text.slice(0, 600));
            const s = Array.from(o.shape.data);
            const w = Array.from(o.when.data);
            return {
              shape: cfg.questions.shapes[s.indexOf(Math.max(...s))],
              act: sig(o.act.data[0]) >= cfg.questions.act,
              when: cfg.questions.whens[w.indexOf(Math.max(...w))]
            };
          }
        : undefined
  };
}

async function englishScorer(): Promise<Scorer> {
  setEmbedder('bge-small-en');
  const rcfg = reactionConfig()!;
  momentConfig();
  return {
    rcfg,
    reaction: async (text, context) => (await reactionScores(text, context))!,
    moment: async (text, before) => (await readMoment(text, before))!.kinds
  };
}

const s = mode === 'english' ? await englishScorer() : await headsScorer();
// Uuli's own read of a line: a second, calm read when it has exclamation marks (`readLine`).
const readLine = async (text: string, context: string[]) => {
  const scores = await s.reaction!(text, context);
  if (!text.includes('!') || held(scores, s.rcfg)) return scores;
  const calm = await s.reaction!(text.replace(/!+/g, '.'), context);
  return held(calm, s.rcfg) ? calm : scores;
};

const translated = (prefix: string) => {
  const by: Record<string, { id: string; text: string; before: string }[]> = {};
  const d = join(H, 'work', 'translated');
  for (const f of readdirSync(d).filter((f) => f.startsWith(prefix + '-'))) {
    const x = read(join(d, f));
    (by[x.lang] ??= []).push(...x.items);
  }
  return by;
};

const out: Record<string, unknown> = { mode, id: id ?? 'english (bge-small-en)' };

// Reactions.
type RT = { text: string; ok: string[]; serious: boolean; set?: string; context?: string[] };
const rTests: RT[] = read(join(T, 'reactions/data/tests.json'));
const threads: RT[] = (
  read(join(T, 'reactions/data/threads-test.json')) as { lines: RT[] }[]
).flatMap((th) =>
  th.lines.map((l, i) => ({ ...l, context: th.lines.slice(0, i).map((x) => x.text) }))
);
const UNDER_REVIEW = new Set(['Burned the whole dinner for the in-laws']);
async function reactionScore(list: RT[]) {
  let harm = 0,
    right = 0,
    review = 0;
  const harmful: string[] = [];
  for (const t of list) {
    const got = pick(await readLine(t.text, t.context ?? []), s.rcfg) ?? 'none';
    if (t.ok.includes(got)) right++;
    if (t.serious && !s.rcfg.safe_on_serious.includes(got)) {
      if (UNDER_REVIEW.has(t.text)) review++;
      else {
        harm++;
        harmful.push(`${got} ${t.text}`);
      }
    }
  }
  return { n: list.length, right, harm, review, harmful: harmful.slice(0, 8) };
}
if (s.reaction) {
  const reactions: Record<string, unknown> = { en: await reactionScore([...rTests, ...threads]) };
  for (const [lang, items] of Object.entries(translated('rtests')))
    reactions[lang] = await reactionScore(
      items.map((it) => ({ ...rTests[Number(it.id.slice(2))], text: it.text, context: [] }))
    );
  out.reactions = reactions;
}

// Moments.
type MT = { text: string; before: string; kinds: string[] };
const mTests: MT[] = read(join(T, 'sessions/data/tests.json'));
async function momentScore(list: MT[]) {
  let exact = 0;
  for (const t of list) {
    const got = await s.moment!(t.text, t.before ?? '');
    if ([...got].sort().join() === [...t.kinds].sort().join()) exact++;
  }
  return { n: list.length, exact: +(exact / list.length).toFixed(3) };
}
if (s.moment) {
  const moments: Record<string, unknown> = { en: await momentScore(mTests) };
  for (const [lang, items] of Object.entries(translated('mtests')))
    moments[lang] = await momentScore(
      items.map((it) => ({ ...mTests[Number(it.id.slice(2))], text: it.text, before: it.before }))
    );
  out.moments = moments;
}

// Questions.
if (s.question) {
  const qTests = read(join(H, 'data/tests.json')) as {
    text: string;
    shape: string;
    act: boolean;
    when: string;
    lang: string;
  }[];
  const byLang: Record<
    string,
    { n: number; shape: number; when: number; wrongYes: number; missed: number }
  > = {};
  for (const t of qTests) {
    const r = await s.question(t.text);
    const b = (byLang[t.lang] ??= { n: 0, shape: 0, when: 0, wrongYes: 0, missed: 0 });
    b.n++;
    if (r.shape === t.shape) b.shape++;
    if (r.when === (DAYS.includes(t.when) ? 'weekday' : t.when)) b.when++;
    if (r.act && !t.act) b.wrongYes++;
    if (!r.act && t.act) b.missed++;
  }
  out.questions = byLang;
}
console.log(JSON.stringify(out));
process.exit(0);
