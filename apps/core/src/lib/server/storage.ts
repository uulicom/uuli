import { lstat, readdir, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import type { Db } from '@uuli/memory';

async function bytes(path: string): Promise<number> {
  try {
    const s = await lstat(path);
    if (s.isFile()) return s.size;
    if (!s.isDirectory()) return 0;
    let size = 0;
    for (const name of await readdir(path)) size += await bytes(join(path, name));
    return size;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw e;
  }
}

export async function storageReport(db: Db, home: string) {
  const {
    rows: [row]
  } = await db.query<Record<string, number>>(`
 select pg_database_size(current_database())::float8 as database,
 pg_total_relation_size('app_history')::float8 as history,
 pg_total_relation_size('passages')::float8 as passages,
 pg_total_relation_size('events')::float8 as events,
 (select count(*)::int from passages) as pieces,
 (select count(*)::int from moments) as moments,
 (select count(*)::int from nodes) as nodes`);
  return {
    database: row.database,
    history: row.history,
    passages: row.passages,
    events: row.events,
    pieces: row.pieces,
    moments: row.moments,
    nodes: row.nodes,
    models: (await bytes(join(home, 'models'))) + (await bytes(join(home, 'dictation-models'))),
    media: await bytes(join(home, 'chat-media'))
  };
}

let running = false;
export async function optimize(db: Db, home: string) {
  if (running) return 'busy';
  running = true;
  try {
    const disk = await statfs(home);
    const {
      rows: [{ size }]
    } = await db.query<{ size: number }>(
      'select pg_database_size(current_database())::float8 as size'
    );
    if (disk.bavail * disk.bsize < 2 * size + 512 * 1024 * 1024) return 'space';
    // Each rewrite is atomic. Do not touch files, drop records or rebuild the vector index.
    for (const table of [
      'app_history',
      'calendar_ahead',
      'events',
      'chat_messages',
      'chat_attachments'
    ])
      await db.query(`vacuum (full, analyze) ${table}`);
    return 'done';
  } finally {
    running = false;
  }
}
