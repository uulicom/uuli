// Every model can load at the same moment, on every thread of one process, and none fails.
// ONNX Runtime leaks one model's weights-file path into another's when two sessions start at once
// on two threads (`src/load-lock.ts`); before the lock, five threads loading at once failed about
// one load in 75 ("file_size: No such file or directory [.../Xenova/bge-small-/...onnx_data]").
// This runs the app's own threads (`embed-worker.ts`, `model-worker.ts`) on the real weights,
// started together, many times over, in a child process without the test runner's mark.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const SRC = new URL('../src/', import.meta.url).href;
const ROUNDS = 12;

const CHILD = `
import { Worker } from 'node:worker_threads';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assetsDir } from ${JSON.stringify(SRC + 'index.ts')};
import { loadLock } from ${JSON.stringify(SRC + 'load-lock.ts')};
const assets = assetsDir();
const src = fileURLToPath(${JSON.stringify(SRC)});
const embedders = [
  ['Xenova/multilingual-e5-small', 'mean'],
  ['Xenova/bge-small-en-v1.5', 'cls']
].filter(([m]) => existsSync(join(assets, m, 'onnx')));
const pairs = [
  { model: 'uuli/moments', max: 64, first: '', second: 'no, use tabs', idsOnly: false },
  { model: 'uuli/reactions', max: 64, first: null, second: 'we got the house!', idsOnly: false },
  { model: 'uuli/heads', max: 64, first: 'question: ', second: 'what is on tomorrow?', idsOnly: true }
].filter((p) => existsSync(join(assets, p.model, 'onnx', 'model_quantized.onnx')));
if (embedders.length + pairs.length < 2) {
  console.error('Fewer than two models here. Fetch them once: npm run fetch -w @uuli/models');
  process.exit(2);
}
const ask = (file, data, message) =>
  new Promise((done) => {
    const w = new Worker(join(src, file), {
      workerData: { ...data, assets, loadLock },
      execArgv: process.execArgv.filter((a) => !a.startsWith('--input-type'))
    });
    w.on('message', (m) => {
      done(m.error ? m.error : null);
      void w.terminate();
    });
    w.on('error', (e) => done(String(e)));
    w.postMessage(message);
  });
const failed = [];
for (let round = 0; round < ${ROUNDS}; round++) {
  const out = await Promise.all([
    ...embedders.map(([model, pooling]) =>
      ask('embed-worker.ts', { model, pooling }, { id: 0, texts: ['a line to read'] })
    ),
    ...pairs.map((p) => ask('model-worker.ts', {}, { id: 0, kind: 'pair', ask: p }))
  ]);
  failed.push(...out.filter(Boolean).map((e) => String(e).slice(0, 300)));
}
console.log(JSON.stringify({ loads: ${ROUNDS} * (embedders.length + pairs.length), failed }));
process.exit(0);
`;

test('every model loads at once on its own thread, many times over, and no load fails', () => {
  const env: NodeJS.ProcessEnv = { ...process.env, UULI_SANDBOX: '1' };
  delete env.NODE_TEST_CONTEXT;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', CHILD], {
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const { loads, failed } = JSON.parse(out.trim().split('\n').at(-1)!) as {
    loads: number;
    failed: string[];
  };
  assert.ok(loads >= ROUNDS * 2);
  assert.deepEqual(failed, []);
});
