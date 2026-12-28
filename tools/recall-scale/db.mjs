import { existsSync, readFileSync, writeFileSync, mkdirSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { realpathSync } from 'node:fs';
import { record } from './corpus.mjs';
import { fixtures } from './fixtures.mjs';
export { fixtures };
export const root = resolve(process.argv[2]);
if (
  !/^\/private\/tmp\/recall\.[a-zA-Z0-9]+$/.test(root) ||
  realpathSync(root) !== root ||
  !existsSync(join(root, 'encode.log')) ||
  ['fixture', 'home'].some(
    (key) => existsSync(join(root, key)) && realpathSync(join(root, key)) !== join(root, key)
  )
)
  throw Error('Use a fresh benchmark scratch directory.');
process.env.UULI_HOME = join(root, 'fixture');
process.env.HOME = join(root, 'home');
mkdirSync(process.env.HOME, { recursive: true });
process.env.UULI_SCAN_HOME = process.env.HOME;
process.env.UULI_NO_WATCH = '1';
process.env.UULI_DB = 'postgres';
process.env.UULI_EMBEDDER = 'multilingual-e5-small';
const { memory } = await import('@uuli/memory');
const { embed } = await import('@uuli/models');
export const m = await memory();
const db = m.db;
export const q = async (sql, params = []) => (await db.query(sql, params)).rows;
export const log = (...a) => console.log(new Date().toISOString(), ...a);
function binary(start, count, vectors, rows) {
  const buf = Buffer.allocUnsafe(19 + count * 2048 + (rows ? rows.length * 5000 : 0) + 2);
  let p = 0;
  function i16(v) {
    p = buf.writeInt16BE(v, p);
  }
  function i32(v) {
    p = buf.writeInt32BE(v, p);
  }
  function str(v) {
    i32(Buffer.byteLength(v));
    p += buf.write(v, p);
  }
  p += buf.write('PGCOPY\n\xff\r\n\0', p, 'latin1');
  i32(0);
  i32(0);
  for (let j = 0; j < count; j++) {
    const i = j + start,
      id = rows ? rows[j].id : 'b' + i;
    i16(7);
    str(id);
    str('files');
    str('doc');
    str(id);
    str(rows ? rows[j].text : record(i));
    i32(8);
    p = buf.writeBigInt64BE(BigInt(820000000000000 - (i % 31536000) * 1000000), p);
    i32(1540);
    i16(384);
    i16(0);
    for (let k = 0; k < 384; k++)
      p = buf.writeFloatBE(Math.round(vectors[j * 384 + k] * 1e6) / 1e6, p);
  }
  i16(-1);
  return buf.subarray(0, p);
}
async function copy(buf) {
  const path = join(root, 'copy.bin');
  writeFileSync(path, buf, { mode: 0o600, flag: 'wx' });
  try {
    await q(
      `copy passages(id,source,kind,item,text,at,embedding) from '${path}' with(format binary)`
    );
  } finally {
    unlinkSync(path);
  }
}
export async function grow(n) {
  if (!Number.isSafeInteger(n) || n < fixtures.length || n > 5000000) throw Error('Invalid scale');
  await m.setSetting('access', { sources: {}, folders: [], aiReadsText: true });
  let old = Number((await q('select count(*) n from passages'))[0].n);
  if (old > n) throw Error('Non-monotone checkpoint');
  log('start', old, n, 'fixed', fixtures.length);
  if (old < n) {
    await db.exec('drop index if exists passages_embedding; drop index if exists passages_tsv;');
    if (!old) {
      const a = await embed(fixtures.map((x) => x.text));
      await copy(binary(0, fixtures.length, a.flat(), fixtures));
      old = fixtures.length;
    }
    const check = await embed([0, 101, 4321].map(record));
    for (let i = old - fixtures.length; i < n - fixtures.length;) {
      const b = Math.floor(i / 10000),
        skip = i % 10000,
        size = Math.min(10000 - skip, n - fixtures.length - i);
      const path = join(root, b + '.f32');
      if (!existsSync(path)) throw Error('Missing shard ' + path);
      const buf = readFileSync(path),
        v = new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4);
      if (v.length !== 3840000) throw Error('Vector count');
      if (b === 0) {
        const delta = Math.max(
          ...check.flatMap((a, j) => a.map((x, k) => Math.abs(x - v[[0, 101, 4321][j] * 384 + k])))
        );
        log('difference from app embeddings', delta);
        if (delta > 0.00001) throw Error('Model drift');
      }
      await copy(binary(i, size, v.subarray(skip * 384)));
      i += size;
      if (i % 100000 === 0) log('copied', i);
    }
  }
  await db.exec(
    `set maintenance_work_mem='20GB'; set max_parallel_maintenance_workers=7; set work_mem='256MB'; alter table passages set (parallel_workers=7);`
  );
  log('indexing', n);
  await q(
    'create index if not exists passages_embedding on passages using hnsw (embedding vector_cosine_ops)'
  );
  log('index built');
  await q('create index if not exists passages_tsv on passages using gin(tsv)');
  await q('alter table passages reset (parallel_workers)');
  await q('analyze passages');
  log(
    'ready',
    await q(
      "select count(*) n,count(embedding) vectors,pg_total_relation_size('passages') bytes,pg_relation_size('passages_embedding') hnsw from passages"
    )
  );
}
