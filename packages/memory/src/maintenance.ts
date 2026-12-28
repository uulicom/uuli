import type { Db } from './db.ts';

// PGlite has no autovacuum worker. Reuse vacated pages without a blocking FULL rewrite.
// Never run this in a transaction. Native installations keep PostgreSQL's own scheduler.
export async function vacuumMemory(db: Db, now = Date.now()) {
  const key = 'memory-vacuum-at';
  const { rows } = await db.query<{ value: number }>('select value from settings where key = $1', [
    key
  ]);
  const age = now - rows[0]?.value;
  if (age >= 0 && age < 86400000) return false;
  for (const table of ['app_history', 'events', 'calendar_ahead', 'settings']) {
    await db.query(`vacuum (analyze, truncate false) ${table}`);
  }
  await db.query(
    'insert into settings (key,value) values ($1,$2::jsonb) on conflict (key) do update set value=excluded.value',
    [key, JSON.stringify(now)]
  );
  return true;
}
