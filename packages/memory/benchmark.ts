// Synthetic data only. Each invocation owns a fresh temporary home.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { embedderSpec } from '@uuli/models/scale';
import { Memory, chosenEngine } from './src/index.ts';

const n = Number(process.argv[2] ?? 1000);
if (!Number.isSafeInteger(n) || n < 1 || n > 5000000) throw Error('Choose 1 to 5000000 passages.');
const engine = chosenEngine();
if (engine === 'pglite' && n > 100000) throw Error('Use UULI_DB=postgres above 100000 passages.');
const dir = await mkdtemp(join(tmpdir(), 'uuli-bench-'));
try {
  const m = await Memory.openHome(dir);
  try {
    const start = performance.now();
    const dims = embedderSpec().dims;
    for (let i = 0; i < n; i += 500) {
      await m.db.query(
        `insert into passages (id,source,kind,item,text,embedding)
    select 'piece'||i,'files','doc','file'||i,'Garden workshop notes '||i,
      array(select sin(i::float8 * j + j * j)::real from generate_series(1,$3::int) j)::vector
    from generate_series($1::int,$2::int) i`,
        [i + 1, Math.min(n, i + 500), dims]
      );
    }
    const insertMs = performance.now() - start;
    const bytes = async () =>
      Number(
        (await m.db.query<{ bytes: string }>("select pg_total_relation_size('passages') bytes"))
          .rows[0].bytes
      );
    const size = await bytes();
    const trials = [];
    let hits = 0,
      exactHits = 0,
      overlap = 0;
    const exactTimes = [];
    for (let i = 0; i < 20; i++) {
      const id = 'piece' + (1 + Math.floor((i * n) / 20));
      const t = performance.now();
      const r = await m.db.query<{ id: string }>(
        `select id from passages order by embedding <=> (select embedding from passages where id=$1) limit 5`,
        [id]
      );
      trials.push(performance.now() - t);
      if (r.rows.some((row) => row.id === id)) hits++;
      // The extra arithmetic forces a full sort instead of HNSW. Use the same query vector.
      const tExact = performance.now();
      const exact = await m.db.query<{ id: string }>(
        `select id from passages order by (embedding <=> (select embedding from passages where id=$1)) + 0 limit 5`,
        [id]
      );
      exactTimes.push(performance.now() - tExact);
      if (exact.rows.some((row) => row.id === id)) exactHits++;
      overlap += r.rows.filter((row) => exact.rows.some((other) => other.id === row.id)).length;
    }
    exactTimes.sort((a, b) => a - b);
    trials.sort((a, b) => a - b);
    console.log(
      JSON.stringify({
        engine,
        n,
        insertMs,
        bytes: size,
        bytesPerPassage: size / n,
        selfHits: hits,
        queries: 20,
        exactHits,
        exactP95Ms: exactTimes[18],
        overlapAtFive: overlap / (20 * Math.min(n, 5)),
        p95Ms: trials[18],
        rss: process.memoryUsage().rss
      })
    );
  } finally {
    await m.close();
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
