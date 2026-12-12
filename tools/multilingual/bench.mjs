#!/usr/bin/env node
// Memory and speed of one model, in a process of its own (2026-12-04), for choosing between the
// small and base multilingual models. Prints one JSON line.
//   node bench.mjs embed <assets folder> <model id> <pooling>      an embedding model
//   node bench.mjs heads <folder holding the model folder> <model folder>   a heads model
// embed: disk size, memory (RSS) after loading and after 2,000 passages, passages a second in
// batches of 32 (as Uuli embeds), and one question's time (median of 50).
// heads: disk size, memory after loading, and one read's time (median of 100 each) for a
// question, a reaction pair and a moment pair. Texts are invented (tools/*/data).
import { readFileSync, statSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { AutoModel, AutoTokenizer, env, pipeline } from '@huggingface/transformers';

const [kind, dir, id, pooling] = process.argv.slice(2);
env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = dir + '/';
env.cacheDir = dir;

const root = new URL('../../', import.meta.url).pathname;
const rss = () => Math.round(process.memoryUsage().rss / 1e6);
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const size = (p) => {
  let n = 0;
  for (const f of readdirSync(p, { withFileTypes: true }))
    n += f.isDirectory() ? size(join(p, f.name)) : statSync(join(p, f.name)).size;
  return n;
};
const texts = JSON.parse(readFileSync(join(root, 'tools/reactions/data/examples.json'), 'utf8'))
  .map((d) => d.text)
  .concat(
    JSON.parse(readFileSync(join(root, 'tools/sessions/data/examples.json'), 'utf8')).map(
      (d) => d.text
    )
  );
const qs = JSON.parse(readFileSync(join(root, 'tools/multilingual/data/tests.json'), 'utf8')).map(
  (d) => d.text
);

const before = rss();
const out = {
  kind,
  id,
  disk_mb: Math.round(size(join(dir, id, 'onnx')) / 1e6),
  rss_start_mb: before
};
if (kind === 'embed') {
  const fe = await pipeline('feature-extraction', id, { dtype: 'q8' });
  await fe(['passage: warm up'], { pooling, normalize: true });
  out.rss_loaded_mb = rss();
  const batch = texts.slice(0, 2000).map((t) => 'passage: ' + t.slice(0, 1000));
  const t0 = performance.now();
  for (let i = 0; i < batch.length; i += 32)
    await fe(batch.slice(i, i + 32), { pooling, normalize: true });
  out.passages_per_s = Math.round(batch.length / ((performance.now() - t0) / 1000));
  out.rss_after_mb = rss();
  const times = [];
  for (const q of qs.slice(0, 50)) {
    const t = performance.now();
    await fe(['query: ' + q], { pooling, normalize: true });
    times.push(performance.now() - t);
  }
  out.question_ms = +median(times).toFixed(1);
} else {
  const tok = await AutoTokenizer.from_pretrained(id);
  const model = await AutoModel.from_pretrained(id, { dtype: 'q8' });
  const run = async (a, b) => {
    const e = tok([a], { text_pair: [b], padding: true, truncation: true, max_length: 256 });
    return model({ input_ids: e.input_ids, attention_mask: e.attention_mask });
  };
  await run('question: ', 'warm up');
  out.rss_loaded_mb = rss();
  for (const [name, a, list] of [
    ['question', 'question: ', qs],
    ['reaction', 'reaction: an earlier line', texts.slice(0, 100)],
    ['moment', 'moment: I made the change you asked for.', texts.slice(15000, 15100)]
  ]) {
    const times = [];
    for (const t of list.slice(0, 100)) {
      const s = performance.now();
      await run(a, t.slice(0, 600));
      times.push(performance.now() - s);
    }
    out[`${name}_ms`] = +median(times).toFixed(1);
  }
  out.rss_after_mb = rss();
}
console.log(JSON.stringify(out));
process.exit(0);
