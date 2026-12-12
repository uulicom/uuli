// Groups unit vectors by meaning. Nothing is random, so the same vectors always give the same
// clusters, and a body below `mergeSim` from every member of a cluster cannot change it:
//   1. Every pair of bodies at or above `mergeSim` is found, exactly, on worker threads.
//   2. Average linkage over those pairs: two clusters join while the average similarity between
//      their members is at least `mergeSim`, best pair first.
//   3. Every body goes to its nearest cluster centre; one below `noiseSim` joins no topic.
//
// All three run on a worker thread of their own, never the server's (`clusterVectors`). This
// module is that worker's entry and the pair-search workers' too: a worker started on this file
// with a job's marker runs that job. One file, so the app's staging (which turns each .ts into .js
// but rewrites only import specifiers) finds it.

import { availableParallelism } from 'node:os';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

export interface ClusterOptions {
  /** Average member similarity two clusters need to merge. */
  mergeSim: number;
  /** Similarity to its centre a point needs to count as a member. */
  noiseSim: number;
}

export interface Cluster {
  /** Indexes into the input vectors. */
  members: number[];
  /** Each member's similarity to the centre, in the same order. */
  sims: number[];
  centroid: Float32Array;
}

/** A small seeded random generator (mulberry32), so runs repeat exactly. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Four running sums, so the adds do not wait on each other. */
function dotAt(a: Float32Array, ai: number, b: Float32Array, bi: number, d: number): number {
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  let s3 = 0;
  let j = 0;
  for (; j + 3 < d; j += 4) {
    s0 += a[ai + j] * b[bi + j];
    s1 += a[ai + j + 1] * b[bi + j + 1];
    s2 += a[ai + j + 2] * b[bi + j + 2];
    s3 += a[ai + j + 3] * b[bi + j + 3];
  }
  for (; j < d; j++) s0 += a[ai + j] * b[bi + j];
  return s0 + s1 + s2 + s3;
}

/** The nearest centre to point i and its similarity. */
function nearest(
  vecs: Float32Array,
  i: number,
  cents: Float32Array,
  k: number,
  d: number
): [number, number] {
  let best = 0;
  let bestSim = -Infinity;
  const off = i * d;
  for (let c = 0; c < k; c++) {
    const s = dotAt(vecs, off, cents, c * d, d);
    if (s > bestSim) {
      bestSim = s;
      best = c;
    }
  }
  return [best, bestSim];
}

function normalizeInto(src: Float64Array, so: number, dst: Float32Array, dO: number, d: number) {
  let n = 0;
  for (let j = 0; j < d; j++) n += src[so + j] * src[so + j];
  n = Math.sqrt(n);
  if (n === 0) return false;
  for (let j = 0; j < d; j++) dst[dO + j] = src[so + j] / n;
  return true;
}

// ---- The pair search --------------------------------------------------------------------------

const PAIRS_JOB = 'uuli-topics-pairs';
/** Pairs per block a share collects, so a growing list never holds twice its size. */
const BLOCK = 1 << 16;
/**
 * The bound may skip a pair only when it is below the floor by this much: a thousand times the
 * rounding in the projections, so a pair at or above the floor is never skipped.
 */
const SLACK = 1e-4;

interface PairJob {
  job: typeof PAIRS_JOB;
  n: number;
  d: number;
  /** Width of the bound's basis: a quarter of d, in steps of 4. */
  k: number;
  floor: number;
  parts: number;
  vecs: SharedArrayBuffer;
  basis: SharedArrayBuffer;
  proj: SharedArrayBuffer;
  rest: SharedArrayBuffer;
  /** Int32 [rows projected by shares that finished, aborted]. */
  sync: SharedArrayBuffer;
}

/** On plain (not shared) buffers, so a worker can hand them over without a copy. */
interface PairBlock {
  /** [a, b, a, b, ...] with a < b. */
  ids: Int32Array<ArrayBuffer>;
  sims: Float32Array<ArrayBuffer>;
}

/**
 * The bound's basis: the k directions that hold most of the vectors' length, from a strided
 * sample, by a few rounds of subspace iteration. It decides only which dot products are skipped,
 * never a result: a pair the bound lets through gets the full dot product.
 */
function boundBasis(v: Float32Array, n: number, d: number, k: number): Float64Array {
  const q = new Float64Array(k * d);
  if (k === 0) return q;
  const m = new Float64Array(d * d);
  const step = Math.max(1, Math.floor(n / 1024));
  for (let i = 0; i < n; i += step) {
    const o = i * d;
    for (let a = 0; a < d; a++) {
      const x = v[o + a];
      for (let b = a; b < d; b++) m[a * d + b] += x * v[o + b];
    }
  }
  for (let a = 0; a < d; a++) for (let b = 0; b < a; b++) m[a * d + b] = m[b * d + a];
  for (let c = 0; c < k; c++) q[c * d + c] = 1;
  const z = new Float64Array(k * d);
  for (let round = 0; round < 8; round++) {
    for (let c = 0; c < k; c++) {
      for (let a = 0; a < d; a++) {
        let s = 0;
        for (let b = 0; b < d; b++) s += m[a * d + b] * q[c * d + b];
        z[c * d + a] = s;
      }
    }
    // Gram-Schmidt; a direction that collapses stays zero, which keeps the bound valid.
    for (let c = 0; c < k; c++) {
      for (let p = 0; p < c; p++) {
        let s = 0;
        for (let a = 0; a < d; a++) s += z[c * d + a] * z[p * d + a];
        for (let a = 0; a < d; a++) z[c * d + a] -= s * z[p * d + a];
      }
      let len = 0;
      for (let a = 0; a < d; a++) len += z[c * d + a] * z[c * d + a];
      len = Math.sqrt(len);
      for (let a = 0; a < d; a++) z[c * d + a] = len > 1e-9 ? z[c * d + a] / len : 0;
    }
    q.set(z);
  }
  return q;
}

/** Each of this share's rows: its coordinates in the basis, and the length of what is left. */
function projectRows(job: PairJob, part: number): void {
  const { n, d, k, parts } = job;
  const v = new Float32Array(job.vecs);
  const q = new Float64Array(job.basis);
  const p = new Float32Array(job.proj);
  const rest = new Float32Array(job.rest);
  for (let i = part; i < n; i += parts) {
    const o = i * d;
    let whole = 0;
    for (let j = 0; j < d; j++) whole += v[o + j] * v[o + j];
    let inside = 0;
    for (let c = 0; c < k; c++) {
      let s = 0;
      for (let j = 0; j < d; j++) s += v[o + j] * q[c * d + j];
      p[i * k + c] = s;
      inside += s * s;
    }
    rest[i] = Math.sqrt(Math.max(0, whole - inside));
  }
}

/**
 * Every pair (a, b), a in this share's rows and b > a, whose similarity is at least the floor.
 * The dot of two vectors is at most the dot of their coordinates in the basis plus the product of
 * what is left of each (Cauchy-Schwarz), so a pair whose bound is below the floor is skipped
 * without its full dot product.
 */
function pairRows(job: PairJob, part: number): PairBlock[] {
  const { n, d, k, floor, parts } = job;
  const v = new Float32Array(job.vecs);
  const p = new Float32Array(job.proj);
  const rest = new Float32Array(job.rest);
  const cut = floor - SLACK;
  const blocks: PairBlock[] = [];
  let ids = new Int32Array(2 * BLOCK);
  let sims = new Float32Array(BLOCK);
  let len = 0;
  for (let a = part; a < n; a += parts) {
    const ao = a * d;
    const po = a * k;
    const ra = rest[a];
    for (let b = a + 1; b < n; b++) {
      const pb = b * k;
      let u0 = 0;
      let u1 = 0;
      let u2 = 0;
      let u3 = 0;
      for (let c = 0; c < k; c += 4) {
        u0 += p[po + c] * p[pb + c];
        u1 += p[po + c + 1] * p[pb + c + 1];
        u2 += p[po + c + 2] * p[pb + c + 2];
        u3 += p[po + c + 3] * p[pb + c + 3];
      }
      if (u0 + u1 + u2 + u3 + ra * rest[b] < cut) continue;
      const bo = b * d;
      let s0 = 0;
      let s1 = 0;
      let s2 = 0;
      let s3 = 0;
      let j = 0;
      for (; j + 3 < d; j += 4) {
        s0 += v[ao + j] * v[bo + j];
        s1 += v[ao + j + 1] * v[bo + j + 1];
        s2 += v[ao + j + 2] * v[bo + j + 2];
        s3 += v[ao + j + 3] * v[bo + j + 3];
      }
      for (; j < d; j++) s0 += v[ao + j] * v[bo + j];
      const s = s0 + s1 + s2 + s3;
      if (s < floor) continue;
      if (len === BLOCK) {
        blocks.push({ ids, sims });
        ids = new Int32Array(2 * BLOCK);
        sims = new Float32Array(BLOCK);
        len = 0;
      }
      ids[2 * len] = a;
      ids[2 * len + 1] = b;
      sims[len++] = s;
    }
  }
  blocks.push({ ids: ids.slice(0, 2 * len), sims: sims.slice(0, len) });
  return blocks;
}

// A worker started on this file for a pair search: project this share's rows, wait until every
// share has projected (the pairs read all rows), then find this share's pairs.
if (!isMainThread && (workerData as { pairs?: PairJob } | null)?.pairs?.job === PAIRS_JOB) {
  const { pairs: job, part } = workerData as { pairs: PairJob; part: number };
  projectRows(job, part);
  const sync = new Int32Array(job.sync);
  Atomics.add(sync, 0, 1);
  Atomics.notify(sync, 0);
  for (let seen = Atomics.load(sync, 0); seen < job.parts; seen = Atomics.load(sync, 0)) {
    if (Atomics.load(sync, 1) === 1) process.exit(0);
    Atomics.wait(sync, 0, seen, 1000);
  }
  const blocks = pairRows(job, part);
  // A worker thread always has a port to the thread that started it.
  parentPort!.postMessage(
    blocks,
    blocks.flatMap((bl) => [bl.ids.buffer, bl.sims.buffer])
  );
}

function shared(bytes: number): SharedArrayBuffer {
  return new SharedArrayBuffer(Math.max(4, bytes));
}

/**
 * Every pair of the `n` unit vectors whose similarity is at least `floor`, exactly.
 * `threads` 0 runs here on this thread; otherwise rows are dealt round-robin to that many workers.
 */
export async function closePairs(
  vecs: Float32Array,
  n: number,
  d: number,
  floor: number,
  threads: number
): Promise<PairBlock[]> {
  const k = (d >> 2) & ~3;
  const parts = Math.max(1, Math.min(threads, Math.ceil(n / 256)));
  const job: PairJob = {
    job: PAIRS_JOB,
    n,
    d,
    k,
    floor,
    parts: threads === 0 ? 1 : parts,
    vecs: shared(n * d * 4),
    basis: shared(k * d * 8),
    proj: shared(n * k * 4),
    rest: shared(n * 4),
    sync: shared(8)
  };
  new Float32Array(job.vecs).set(vecs.subarray(0, n * d));
  new Float64Array(job.basis).set(boundBasis(vecs, n, d, k));
  if (threads === 0) {
    projectRows(job, 0);
    return pairRows(job, 0);
  }
  const workers: Worker[] = [];
  try {
    const shares = await Promise.all(
      Array.from(
        { length: parts },
        (_, part) =>
          new Promise<PairBlock[]>((resolve, reject) => {
            const w = new Worker(new URL(import.meta.url), { workerData: { pairs: job, part } });
            workers.push(w);
            w.once('message', resolve);
            w.once('error', reject);
            w.once('exit', (code) => reject(new Error(`pair search worker exited (${code})`)));
          })
      )
    );
    return shares.flat();
  } catch (err) {
    // A share that never starts would leave the others waiting for its rows: stop them all.
    const sync = new Int32Array(job.sync);
    Atomics.store(sync, 1, 1);
    Atomics.notify(sync, 0);
    for (const w of workers) void w.terminate();
    throw err;
  }
}

/** The pairs as one neighbour list per body (both directions), dropping each block once read. */
function neighbourLists(
  n: number,
  blocks: (PairBlock | undefined)[]
): { start: Int32Array; ids: Int32Array; links: Float32Array } {
  // Every block is still there until the second loop reads it.
  const start = new Int32Array(n + 1);
  for (const bl of blocks) for (let e = 0; e < bl!.ids.length; e++) start[bl!.ids[e] + 1]++;
  for (let i = 0; i < n; i++) start[i + 1] += start[i];
  const ids = new Int32Array(start[n]);
  const links = new Float32Array(start[n]);
  const fill = start.slice(0, n);
  for (let x = 0; x < blocks.length; x++) {
    const bl = blocks[x]!;
    for (let e = 0, p = 0; e < bl.ids.length; e += 2, p++) {
      const a = bl.ids[e];
      const b = bl.ids[e + 1];
      ids[fill[a]] = b;
      links[fill[a]++] = bl.sims[p];
      ids[fill[b]] = a;
      links[fill[b]++] = bl.sims[p];
    }
    blocks[x] = undefined;
  }
  return { start, ids, links };
}

/**
 * Average linkage over the pairs at or above `mergeSim`: two clusters join while the average
 * similarity between their members is at least `mergeSim`, best pair first. Two clusters with no
 * such pair between them average below it (an average never exceeds its largest term), so only
 * clusters joined by a pair are compared, and the result is the same as comparing them all.
 * Nearest-neighbour chains find the same merges as best-pair-first. Each cluster keeps its links
 * to its neighbours (Float32; every average is worked in Float64); a merge derives the new links
 * from both parents' and works one out from the cluster sums only when a parent has no fresh value.
 */
function agglomerate(
  vecs: Float32Array,
  n: number,
  d: number,
  weights: ArrayLike<number>,
  blocks: (PairBlock | undefined)[],
  mergeSim: number
): number[][] {
  const lists = neighbourLists(n, blocks);
  const nearIds: Int32Array[] = new Array(n);
  const nearLinks: Float32Array[] = new Array(n);
  for (let i = 0; i < n; i++) {
    nearIds[i] = lists.ids.subarray(lists.start[i], lists.start[i + 1]);
    nearLinks[i] = lists.links.subarray(lists.start[i], lists.start[i + 1]);
  }
  const up = Int32Array.from({ length: n }, (_, i) => i);
  const root = (x: number) => {
    while (up[x] !== x) {
      up[x] = up[up[x]];
      x = up[x];
    }
    return x;
  };
  // A link stored in x's list is fresh while its neighbour has not merged since x's list was made.
  const version = new Int32Array(n);
  const madeAt = new Int32Array(n);
  let clock = 0;
  const sums = new Float64Array(n * d);
  const mass = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    mass[i] = weights[i];
    for (let j = 0; j < d; j++) sums[i * d + j] = vecs[i * d + j] * weights[i];
  }
  const members: number[][] = Array.from({ length: n }, (_, i) => [i]);
  // Four running sums, so the adds do not wait on each other: this is most of the linkage's time.
  const fromSums = (a: number, b: number) => {
    const ao = a * d;
    const bo = b * d;
    let s0 = 0;
    let s1 = 0;
    let s2 = 0;
    let s3 = 0;
    let j = 0;
    for (; j + 3 < d; j += 4) {
      s0 += sums[ao + j] * sums[bo + j];
      s1 += sums[ao + j + 1] * sums[bo + j + 1];
      s2 += sums[ao + j + 2] * sums[bo + j + 2];
      s3 += sums[ao + j + 3] * sums[bo + j + 3];
    }
    for (; j < d; j++) s0 += sums[ao + j] * sums[bo + j];
    return (s0 + s1 + s2 + s3) / (mass[a] * mass[b]);
  };
  /** Brings x's list up to date: live roots only, each once, with fresh links. */
  const seen = new Int32Array(n).fill(-1);
  let tick = 0;
  const refresh = (x: number) => {
    tick++;
    seen[x] = tick;
    const ids = nearIds[x];
    const links = nearLinks[x];
    let len = 0;
    for (let e = 0; e < ids.length; e++) {
      const r = root(ids[e]);
      if (seen[r] === tick) continue;
      seen[r] = tick;
      const fresh = r === ids[e] && version[r] <= madeAt[x];
      ids[len] = r;
      links[len++] = fresh ? links[e] : fromSums(x, r);
    }
    nearIds[x] = ids.subarray(0, len);
    nearLinks[x] = links.subarray(0, len);
    madeAt[x] = clock;
  };
  const pos = new Int32Array(n).fill(-1);
  const alive = new Uint8Array(n).fill(1);
  const done: number[][] = [];
  const chain: number[] = [];
  let next = 0;
  for (;;) {
    if (chain.length === 0) {
      while (next < n && !alive[next]) next++;
      if (next === n) break;
      chain.push(next);
    }
    const a = chain[chain.length - 1];
    const prev = chain.length > 1 ? chain[chain.length - 2] : -1;
    refresh(a);
    const ids = nearIds[a];
    const links = nearLinks[a];
    // Nearest neighbour; on a tie the one below a in the chain, then the lowest index.
    let b = -1;
    let best = -Infinity;
    for (let e = 0; e < ids.length; e++) {
      const c = ids[e];
      const s = links[e];
      if (s > best || (s === best && (c === prev || (b !== prev && c < b)))) {
        best = s;
        b = c;
      }
    }
    if (b < 0 || best < mergeSim) {
      // An average never rises as clusters grow, so a cluster with no partner now never gets one.
      alive[a] = 0;
      done.push(members[a]);
      chain.pop();
      continue;
    }
    if (b !== prev) {
      chain.push(b);
      continue;
    }
    chain.length -= 2;
    const [keep, gone] = a < b ? [a, b] : [b, a];
    refresh(keep);
    refresh(gone);
    // Union of both lists; where both hold a link, the weighted average of the two is exact.
    const wk = mass[keep];
    const wg = mass[gone];
    const kIds = nearIds[keep];
    const gIds = nearIds[gone];
    const kLinks = nearLinks[keep];
    const gLinks = nearLinks[gone];
    for (let e = 0; e < gIds.length; e++) pos[gIds[e]] = e;
    const outIds = new Int32Array(kIds.length + gIds.length);
    const outLinks = new Float32Array(kIds.length + gIds.length);
    let len = 0;
    for (let j = 0; j < d; j++) sums[keep * d + j] += sums[gone * d + j];
    mass[keep] = wk + wg;
    for (let e = 0; e < kIds.length; e++) {
      const c = kIds[e];
      if (c === gone) continue;
      const g = pos[c];
      outIds[len] = c;
      outLinks[len++] = g >= 0 ? (wk * kLinks[e] + wg * gLinks[g]) / (wk + wg) : -2;
      if (g >= 0) pos[c] = -2;
    }
    for (let e = 0; e < gIds.length; e++) {
      const c = gIds[e];
      if (c !== keep && pos[c] !== -2) {
        outIds[len] = c;
        outLinks[len++] = -2;
      }
      pos[c] = -1;
    }
    for (const i of members[gone]) members[keep].push(i);
    members[gone] = [];
    up[gone] = keep;
    alive[gone] = 0;
    clock++;
    version[keep] = clock;
    for (let e = 0; e < len; e++) if (outLinks[e] === -2) outLinks[e] = fromSums(keep, outIds[e]);
    nearIds[keep] = outIds.subarray(0, len);
    nearLinks[keep] = outLinks.subarray(0, len);
    madeAt[keep] = clock;
    nearIds[gone] = new Int32Array(0);
    nearLinks[gone] = new Float32Array(0);
  }
  return done;
}

/**
 * Clusters `n` unit vectors of `d` numbers (row after row in `vecs`). `weights`
 * says how many inputs each vector stands for, so duplicates pull harder.
 *
 * The whole of it (the pair search's basis, the linkage and the nearest centres) runs on a worker
 * thread of its own, so the server's thread is never held: on 34,000 bodies the linkage alone
 * held it for 9 seconds (2026-12-08). The vectors go over in shared memory, never copied by
 * clone, and the clusters come back in typed arrays that move without a copy. If the worker cannot
 * start, the same work runs on this thread and gives the same clusters.
 */
export async function clusterVectors(
  vecs: Float32Array,
  n: number,
  d: number,
  weights: ArrayLike<number>,
  opts: ClusterOptions
): Promise<Cluster[]> {
  if (n === 0) return [];
  try {
    return await clusterOnThread(vecs, n, d, weights, opts);
  } catch (err) {
    console.warn(
      `topics: clustering on the server's thread, its worker failed: ${(err as Error).message}`
    );
    return clusterHere(vecs, n, d, weights, opts);
  }
}

const CLUSTER_JOB = 'uuli-topics-cluster';

interface ClusterJob {
  job: typeof CLUSTER_JOB;
  vecs: SharedArrayBuffer;
  n: number;
  d: number;
  weights: Float64Array;
  opts: ClusterOptions;
}

/** Clusters as typed arrays: member and similarity lists end to end, `start` says where each begins. */
interface PackedClusters {
  start: Int32Array<ArrayBuffer>;
  members: Int32Array<ArrayBuffer>;
  sims: Float64Array<ArrayBuffer>;
  cents: Float32Array<ArrayBuffer>;
}

function pack(clusters: Cluster[], d: number): PackedClusters {
  const start = new Int32Array(clusters.length + 1);
  clusters.forEach((c, i) => (start[i + 1] = start[i] + c.members.length));
  const members = new Int32Array(start[clusters.length]);
  const sims = new Float64Array(start[clusters.length]);
  const cents = new Float32Array(clusters.length * d);
  clusters.forEach((c, i) => {
    members.set(c.members, start[i]);
    sims.set(c.sims, start[i]);
    cents.set(c.centroid, i * d);
  });
  return { start, members, sims, cents };
}

function unpack(p: PackedClusters, d: number): Cluster[] {
  const out: Cluster[] = [];
  for (let i = 0; i + 1 < p.start.length; i++) {
    const [a, b] = [p.start[i], p.start[i + 1]];
    out.push({
      members: Array.from(p.members.subarray(a, b)),
      // Float64, so each similarity is exactly the one worked out over there.
      sims: Array.from(p.sims.subarray(a, b)),
      centroid: p.cents.slice(i * d, i * d + d)
    });
  }
  return out;
}

function clusterOnThread(
  vecs: Float32Array,
  n: number,
  d: number,
  weights: ArrayLike<number>,
  opts: ClusterOptions
): Promise<Cluster[]> {
  const job: ClusterJob = {
    job: CLUSTER_JOB,
    vecs: shared(n * d * 4),
    n,
    d,
    weights: Float64Array.from(weights),
    opts: { mergeSim: opts.mergeSim, noiseSim: opts.noiseSim }
  };
  new Float32Array(job.vecs).set(vecs.subarray(0, n * d));
  return new Promise<Cluster[]>((resolve, reject) => {
    const w = new Worker(new URL(import.meta.url), { workerData: { cluster: job } });
    w.once('message', (m: PackedClusters | { error: string }) =>
      'error' in m ? reject(new Error(m.error)) : resolve(unpack(m, d))
    );
    w.once('error', reject);
    w.once('exit', (code) => reject(new Error(`clustering worker exited (${code})`)));
  });
}

// A worker started on this file for the whole clustering: the pair search (on workers of its
// own), the linkage and the nearest centres, then the clusters back to the thread that asked.
if (
  !isMainThread &&
  (workerData as { cluster?: ClusterJob } | null)?.cluster?.job === CLUSTER_JOB
) {
  const job = (workerData as { cluster: ClusterJob }).cluster;
  clusterHere(new Float32Array(job.vecs), job.n, job.d, job.weights, job.opts).then(
    (clusters) => {
      const p = pack(clusters, job.d);
      parentPort!.postMessage(p, [p.start.buffer, p.members.buffer, p.sims.buffer, p.cents.buffer]);
    },
    (err: unknown) =>
      parentPort!.postMessage({ error: err instanceof Error ? err.message : String(err) })
  );
}

/** The clustering on whatever thread calls it. */
async function clusterHere(
  vecs: Float32Array,
  n: number,
  d: number,
  weights: ArrayLike<number>,
  opts: ClusterOptions
): Promise<Cluster[]> {
  // Every core but one, so the app stays responsive.
  const threads = Math.max(1, availableParallelism() - 1);
  let blocks: PairBlock[];
  try {
    blocks = await closePairs(vecs, n, d, opts.mergeSim, threads);
  } catch (err) {
    // Worker threads could not start (a packaging fault): the same search on this thread gives
    // the same pairs, only slower. Said once in the log, so a slow scan has a reason on record.
    console.warn(
      `topics: pair search on one thread, worker threads failed: ${(err as Error).message}`
    );
    blocks = await closePairs(vecs, n, d, opts.mergeSim, 0);
  }
  const groups = agglomerate(vecs, n, d, weights, blocks, opts.mergeSim);

  // Every body goes to its nearest centre; one below noiseSim joins no topic.
  const k = groups.length;
  const cents = new Float32Array(k * d);
  const sums = new Float64Array(d);
  groups.forEach((g, c) => {
    sums.fill(0);
    for (const i of g) for (let j = 0; j < d; j++) sums[j] += vecs[i * d + j] * weights[i];
    normalizeInto(sums, 0, cents, c * d, d);
  });
  const members: number[][] = Array.from({ length: k }, () => []);
  const sims: number[][] = Array.from({ length: k }, () => []);
  for (let i = 0; i < n; i++) {
    const [c, s] = nearest(vecs, i, cents, k, d);
    if (s < opts.noiseSim) continue;
    members[c].push(i);
    sims[c].push(s);
  }
  const out: Cluster[] = [];
  for (let c = 0; c < k; c++) {
    if (members[c].length === 0) continue;
    out.push({ members: members[c], sims: sims[c], centroid: cents.slice(c * d, c * d + d) });
  }
  return out;
}
