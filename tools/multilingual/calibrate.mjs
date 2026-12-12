#!/usr/bin/env node
// Lines up the multilingual model's similarity scores with the English model's (2026-12-04,
// docs/decisions/2026-12-04_uuli-reads-every-language.md). Uuli's thresholds (RELEVANT, the topic
// merges, the meaning guards) were measured on bge-small-en's scores; multilingual-e5-small scores
// the same pairs on another scale (most pairs between 0.7 and 0.9). Both models read the same
// invented texts (tools/reactions, tools/sessions, tools/persona-env: nothing from anyone's Mac),
// every pair is scored by both, and each English score is matched to the multilingual score at
// the same share of pairs (quantile matching). Two maps: a passage against a passage ("same"), and
// a question against a passage ("query"), as each model prefixes them. Writes
// packages/models/src/calibration.ts.
//   node tools/multilingual/calibrate.mjs [--n 2500]
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { env, pipeline } from '@huggingface/transformers';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const assets = join(root, 'packages', 'models', 'assets');
env.allowRemoteModels = false;
env.localModelPath = assets + '/';
env.cacheDir = assets;

const N = Number(process.argv[process.argv.indexOf('--n') + 1]) || 2500;
// --base: the base multilingual model (768 numbers) instead of the small one.
const BASE = process.argv.includes('--base');

// The texts: short messages, lines typed to an AI, and the personas' longer writing.
function strings(o, out = []) {
  if (typeof o === 'string') out.push(o);
  else if (Array.isArray(o)) for (const x of o) strings(x, out);
  else if (o && typeof o === 'object') for (const x of Object.values(o)) strings(x, out);
  return out;
}
const read = (p) => JSON.parse(readFileSync(join(root, p), 'utf8'));
let seed = 7;
const rand = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const pick = (arr, n) => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.slice(0, n);
};
const reactions = read('tools/reactions/data/examples.json').map((d) => d.text);
const sessions = read('tools/sessions/data/examples.json').map((d) => d.text);
const persona = [
  ...strings(read('tools/persona-env/personas/priya.json')),
  ...strings(read('tools/persona-env/personas/theo.json'))
].filter((s) => s.length >= 40);
const texts = [
  ...new Set([
    ...pick(reactions, Math.round(N * 0.4)),
    ...pick(sessions, Math.round(N * 0.3)),
    ...pick(persona, Math.round(N * 0.3))
  ])
].map((t) => t.slice(0, 1000));
console.log(`${texts.length} texts`);

const MODELS = {
  bge: {
    id: 'Xenova/bge-small-en-v1.5',
    pooling: 'cls',
    query: 'Represent this sentence for searching relevant passages: ',
    passage: ''
  },
  e5: {
    id: BASE ? 'Xenova/multilingual-e5-base' : 'Xenova/multilingual-e5-small',
    pooling: 'mean',
    query: 'query: ',
    passage: 'passage: '
  }
};

const D = { bge: 384, e5: BASE ? 768 : 384 };
async function vectors(m, prefix) {
  const fe = await pipeline('feature-extraction', m.id, { dtype: 'q8' });
  const d = m === MODELS.bge ? D.bge : D.e5;
  const out = new Float32Array(texts.length * d);
  for (let i = 0; i < texts.length; i += 64) {
    const r = await fe(
      texts.slice(i, i + 64).map((t) => prefix + t),
      { pooling: m.pooling, normalize: true }
    );
    out.set(r.data, i * d);
  }
  return out;
}

/** Every pair's score, a against b (i < j for the same side; every i != j for query). */
function scores(a, b, symmetric, d) {
  const n = texts.length;
  const out = [];
  for (let i = 0; i < n; i++)
    for (let j = symmetric ? i + 1 : 0; j < n; j++) {
      if (i === j) continue;
      let s = 0;
      for (let k = 0; k < d; k++) s += a[i * d + k] * b[j * d + k];
      out.push(s);
    }
  return Float32Array.from(out);
}

/** Knots: each English score from 0.2 to 0.98, with the multilingual score at the same share. */
function knots(eng, multi) {
  const e = Float32Array.from(eng).sort();
  const m = Float32Array.from(multi).sort();
  const at = (sorted, q) =>
    sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))];
  const share = (sorted, v) => {
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sorted[mid] < v) lo = mid + 1;
      else hi = mid;
    }
    return lo / sorted.length;
  };
  const out = [];
  for (let x = 0.2; x <= 0.981; x += 0.02) {
    const q = share(e, x);
    out.push([Number(x.toFixed(2)), Number(at(m, q).toFixed(4)), Number((1 - q).toFixed(6))]);
  }
  return out;
}

const bP = await vectors(MODELS.bge, MODELS.bge.passage);
const bQ = await vectors(MODELS.bge, MODELS.bge.query);
const eP = await vectors(MODELS.e5, MODELS.e5.passage);
const eQ = await vectors(MODELS.e5, MODELS.e5.query);
const same = knots(scores(bP, bP, true, D.bge), scores(eP, eP, true, D.e5));
const query = knots(scores(bQ, bP, false, D.bge), scores(eQ, eP, false, D.e5));
const file = join(
  root,
  'packages',
  'models',
  'src',
  BASE ? 'calibration-base.ts' : 'calibration.ts'
);
const NAME = BASE ? 'CALIBRATION_BASE' : 'CALIBRATION';
const data = {
  from: MODELS.bge.id,
  to: MODELS.e5.id,
  texts: texts.length,
  same,
  query
};
writeFileSync(
  file,
  `// Made by tools/multilingual/calibrate.mjs: do not edit by hand. Each knot is [English score,
// multilingual score at the same share of pairs, share of pairs at or above it], over ${texts.length}
// invented texts read by both models: "same" a passage against a passage, "query" a question against one.
export const ${NAME}: {
  from: string;
  to: string;
  texts: number;
  same: number[][];
  query: number[][];
} = ${JSON.stringify(data)};
`
);
console.log(
  'same',
  same.filter((k) => [0.5, 0.52, 0.56, 0.62, 0.66, 0.72, 0.85, 0.92].includes(k[0]))
);
console.log(
  'query',
  query.filter((k) => [0.5, 0.52, 0.56, 0.62, 0.66, 0.72].includes(k[0]))
);
console.log(`wrote ${file}`);
