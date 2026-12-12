// The pair search and its one-thread fallback. Hand-made vectors, no model.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closePairs, seeded } from '../src/cluster.ts';

const FLOOR = 0.66;

// Groups of near vectors plus lone ones (every third). With 40 groups in 64 numbers there are
// more groups than the bound's basis holds, so many close pairs owe their closeness to what the
// basis leaves out.
function vectors(n: number, d: number, groups: number): Float32Array {
  const rand = seeded(11);
  const out = new Float32Array(n * d);
  for (let i = 0; i < n; i++) {
    const v = Array.from({ length: d }, () => (rand() - 0.5) * 0.3);
    if (i % 3 !== 0) v[i % groups] += 1;
    v[d - 1] += 0.4;
    const len = Math.hypot(...v);
    for (let j = 0; j < d; j++) out[i * d + j] = v[j] / len;
  }
  return out;
}

const key = (blocks: { ids: Int32Array }[]) => {
  const out: string[] = [];
  for (const b of blocks)
    for (let e = 0; e < b.ids.length; e += 2) out.push(`${b.ids[e]}-${b.ids[e + 1]}`);
  return out.sort();
};

/** Every pair at or above the floor is found and every pair below it is not, by brute force. */
function assertExact(vecs: Float32Array, n: number, d: number, pairs: string[]): number {
  const found = new Set(pairs);
  let above = 0;
  for (let a = 0; a < n; a++) {
    for (let b = a + 1; b < n; b++) {
      let s = 0;
      for (let j = 0; j < d; j++) s += vecs[a * d + j] * vecs[b * d + j];
      if (Math.abs(s - FLOOR) < 1e-6) continue;
      if (s > FLOOR) above++;
      assert.equal(found.has(`${a}-${b}`), s > FLOOR, `pair ${a}-${b} at ${s}`);
    }
  }
  return above;
}

test('the pair search finds exactly the pairs at or above the floor, on one thread or several', async () => {
  const [n, d] = [900, 64];
  const vecs = vectors(n, d, 40);
  const here = key(await closePairs(vecs, n, d, FLOOR, 0));
  const workers = key(await closePairs(vecs, n, d, FLOOR, 3));
  assert.deepEqual(workers, here, 'workers and one thread give the same pairs');
  const above = assertExact(vecs, n, d, here);
  assert.ok(above > 1000, `the set has many close pairs (${above})`);
});

test('the pair search is exact for any vector length, not only multiples of four', async () => {
  const [n, d] = [200, 30];
  const vecs = vectors(n, d, 10);
  const above = assertExact(vecs, n, d, key(await closePairs(vecs, n, d, FLOOR, 0)));
  assert.ok(above > 100, `the set has many close pairs (${above})`);
});

// When worker threads cannot start, clusterVectors must run the same search on this thread, give
// the same clusters and say so once in the log. Node's permission model is a real way to make
// `new Worker` fail with no mock: a process started with --permission and no --allow-worker is
// refused every worker. Each run is a child process, so this file's own process keeps its workers.
const CLUSTER = new URL('../src/cluster.ts', import.meta.url).href;

// 600 unit vectors in 20 groups, seeded so both runs cluster the same input.
const CHILD = `
import { clusterVectors, seeded } from ${JSON.stringify(CLUSTER)};
const N = 600, D = 32, rand = seeded(5), vecs = new Float32Array(N * D);
for (let i = 0; i < N; i++) {
  const v = Array.from({ length: D }, () => (rand() - 0.5) * 0.2);
  v[i % 20] += 1;
  const len = Math.hypot(...v);
  for (let j = 0; j < D; j++) vecs[i * D + j] = v[j] / len;
}
const clusters = await clusterVectors(vecs, N, D, new Array(N).fill(1), { mergeSim: 0.66, noiseSim: 0.72 });
console.log(JSON.stringify(clusters.map((c) => c.members.slice().sort((a, b) => a - b))));
`;

// A file, not --eval: workers start with the parent's flags, and --input-type would refuse them.
const dir = mkdtempSync(join(tmpdir(), 'uuli-fallback-'));
const script = join(dir, 'child.mjs');
writeFileSync(script, CHILD);
after(() => rmSync(dir, { recursive: true, force: true }));

// Without NODE_OPTIONS: a loader hook given there runs on a worker of its own, which the
// permission model would refuse before the code under test runs.
const env = { ...process.env };
delete env.NODE_OPTIONS;

function run(flags: string[]) {
  const r = spawnSync(process.execPath, [...flags, script], { encoding: 'utf8', env });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

test('when worker threads cannot start, the search runs on this thread and gives the same clusters', () => {
  const workers = run([]);
  assert.equal(workers.code, 0, workers.err);
  assert.doesNotMatch(workers.err, /pair search on one thread/);
  const refused = run(['--permission', '--allow-fs-read=*']);
  assert.equal(refused.code, 0, `clustering failed instead of falling back: ${refused.err}`);
  assert.match(refused.err, /pair search on one thread/, 'the log says why the scan was slow');
  assert.deepEqual(JSON.parse(refused.out), JSON.parse(workers.out));
  assert.ok(JSON.parse(workers.out).length >= 10, 'the set clusters into its groups');
});
