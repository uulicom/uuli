#!/usr/bin/env node
// Memory of a whole set of models in one process, as Uuli loads them (2026-12-04), for cutting the
// multilingual models' RAM without changing a number they give. Prints one JSON line.
//   node ram.mjs <assets folder> <mode> <embedder> <heads model>...
// mode: stock, or light, light+shared, light+noarena, light+shared+noarena
// stock:  transformers.js as it comes, every model its own tokenizer
// light:  the tokenizer's tree of pieces swapped for a set, its raw word list let go (light.ts)
// shared: light, and one tokenizer for every heads model with the same tokenizer.json
// Weights are mapped from disk when a model folder has model_quantized.onnx_data beside the graph.
// Reports RSS and macOS's footprint (what Activity Monitor shows as Memory) after loading, and
// after a workload: 2,000 passages embedded in batches of 32, then 100 reads per heads model.
// Texts are invented (tools/*/data).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AutoModel, AutoTokenizer, env, pipeline } from '@huggingface/transformers';
import {
  letGoOfWordList,
  lightenTokenizers,
  mappedOptions,
  tokenizerFor
} from '../../packages/models/src/light.ts';

const [dir, mode, embedder, ...heads] = process.argv.slice(2);
env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = dir + '/';
env.cacheDir = dir;

const root = new URL('../../', import.meta.url).pathname;
const mb = (n) => Math.round(n / 1e6);
const footprint = () => {
  const out = execFileSync('footprint', [String(process.pid)], { encoding: 'utf8' });
  const m = out.match(/Footprint:\s+([\d.]+)\s+(KB|MB|GB)/);
  return m ? Math.round(+m[1] * { KB: 1 / 1024, MB: 1, GB: 1024 }[m[2]]) : null;
};
const settle = async () => {
  // Idle for a few seconds, as the app is between reads: V8 gives back what it freed.
  for (let i = 0; i < 4; i++) {
    globalThis.gc?.();
    await new Promise((r) => setTimeout(r, 1000));
  }
};
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const read = (p) => JSON.parse(readFileSync(join(root, p), 'utf8'));
const texts = read('tools/reactions/data/examples.json')
  .map((d) => d.text)
  .concat(read('tools/sessions/data/examples.json').map((d) => d.text));
const qs = read('tools/multilingual/data/tests.json').map((d) => d.text);

const out = { mode, embedder, heads, start_rss: mb(process.memoryUsage().rss) };
const has = (m) => mode.split('+').includes(m);
if (!has('stock')) lightenTokenizers();
const tokFor = (id) =>
  has('shared')
    ? tokenizerFor(id)
    : AutoTokenizer.from_pretrained(id).then((t) => {
        if (has('light')) letGoOfWordList(t);
        return t;
      });
// noarena: ONNX Runtime gives memory back after each read instead of keeping a pool of it.
const opts = (id) => ({
  ...(has('stock') ? {} : mappedOptions(id)),
  ...(has('noarena') ? { session_options: { enableCpuMemArena: false } } : {})
});

const fe = await pipeline('feature-extraction', embedder, { dtype: 'q8', ...opts(embedder) });
if (!has('stock')) letGoOfWordList(fe.tokenizer);
const runs = [];
for (const id of heads) {
  const tok = await tokFor(id);
  const model = await AutoModel.from_pretrained(id, { dtype: 'q8', ...opts(id) });
  runs.push({
    id,
    run: (a, b) => model({ ...tok([a], { text_pair: [b], truncation: true, max_length: 256 }) })
  });
}
await fe(['passage: warm up'], { pooling: 'mean', normalize: true });
for (const r of runs) await r.run('question: ', 'warm up');
await settle();
out.loaded_rss = mb(process.memoryUsage().rss);
out.loaded_footprint = footprint();
out.loaded_heap = mb(process.memoryUsage().heapUsed);

const batch = texts.slice(0, 2000).map((t) => 'passage: ' + t.slice(0, 1000));
let t0 = performance.now();
for (let i = 0; i < batch.length; i += 32)
  await fe(batch.slice(i, i + 32), { pooling: 'mean', normalize: true });
out.passages_per_s = Math.round(batch.length / ((performance.now() - t0) / 1000));
const times = [];
for (const q of qs.slice(0, 50)) {
  const t = performance.now();
  await fe(['query: ' + q], { pooling: 'mean', normalize: true });
  times.push(performance.now() - t);
}
out.question_ms = +median(times).toFixed(1);
for (const r of runs) {
  const ts = [];
  for (const t of texts.slice(15000, 15100)) {
    const s = performance.now();
    await r.run('moment: I made the change you asked for.', t.slice(0, 600));
    ts.push(performance.now() - s);
  }
  out[`${r.id}_ms`] = +median(ts).toFixed(1);
}
await settle();
out.after_rss = mb(process.memoryUsage().rss);
out.after_footprint = footprint();
out.after_heap = mb(process.memoryUsage().heapUsed);
if (process.env.FOOTPRINT)
  console.error(execFileSync('footprint', [String(process.pid)], { encoding: 'utf8' }));
console.log(JSON.stringify(out));
process.exit(0);
