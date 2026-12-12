// Moving memory from PGlite into Uuli's own Postgres, once
// (docs/decisions/2026-12-04_uuli-runs-its-own-postgres.md).
//
// Every row of every table both have is copied as Postgres's own text for each value, read from
// PGlite and parsed again by Postgres, so vectors, JSON, arrays, times and bytes arrive exactly as
// they were. It is one transaction: the counts are checked table by table before it commits, and
// on any failure nothing is kept and the next start tries again. The PGlite folder is left as it
// was, never changed or deleted, and a row in `migrated_from` says the copy is done.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import type { Db, Tx } from './db.ts';

/** Most parameters one INSERT carries (Postgres allows 65,535). */
const MAX_PARAMS = 30_000;
/** Most rows read from PGlite at a time. */
const READ_ROWS = 2_000;

const ident = (name: string) => `"${name.replace(/"/g, '""')}"`;

interface Column {
  name: string;
  /** An identity column, which takes a copied value only with OVERRIDING SYSTEM VALUE. */
  identity: boolean;
  /** A column a sequence fills, whose sequence is moved past the copied values. */
  sequenced: boolean;
}

async function tables(db: Tx): Promise<string[]> {
  const r = await db.query<{ table_name: string }>(
    `select table_name from information_schema.tables
     where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name`
  );
  return r.rows.map((x) => x.table_name);
}

/** The columns a table stores itself: generated ones are computed again on arrival. */
async function columns(db: Tx, table: string): Promise<Column[]> {
  const r = await db.query<{
    column_name: string;
    is_identity: string;
    column_default: string | null;
  }>(
    `select column_name, is_identity, column_default from information_schema.columns
     where table_schema = 'public' and table_name = $1 and is_generated = 'NEVER'
     order by ordinal_position`,
    [table]
  );
  return r.rows.map((c) => ({
    name: c.column_name,
    identity: c.is_identity === 'YES',
    sequenced: c.is_identity === 'YES' || (c.column_default ?? '').startsWith('nextval(')
  }));
}

/** The primary key's columns, in order; empty when the table has none. */
async function primaryKey(db: Tx, table: string): Promise<string[]> {
  const r = await db.query<{ attname: string }>(
    `select a.attname from pg_index i
     join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
     where i.indrelid = $1::regclass and i.indisprimary
     order by array_position(i.indkey, a.attnum)`,
    [`public.${ident(table)}`]
  );
  return r.rows.map((x) => x.attname);
}

async function count(db: Tx, table: string): Promise<number> {
  const r = await db.query<{ n: number }>(`select count(*)::int as n from ${ident(table)}`);
  return r.rows[0].n;
}

/** Copies one table, in pages by its primary key (or by position when it has none). */
async function copyTable(from: PGlite, to: Tx, table: string, cols: Column[]): Promise<number> {
  const names = cols.map((c) => ident(c.name));
  const key = await primaryKey(from, table);
  const overriding = cols.some((c) => c.identity) ? ' overriding system value' : '';
  const perInsert = Math.max(1, Math.floor(MAX_PARAMS / cols.length));
  let copied = 0;
  let last: (string | null)[] | null = null;
  let offset = 0;
  for (;;) {
    const select = `select ${names.map((n) => `${n}::text`).join(', ')}${
      key.length
        ? `, ${key.map((k) => `${ident(k)}::text as ${ident(`__key_${k}`)}`).join(', ')}`
        : ''
    } from ${ident(table)}`;
    type Page = { rows: Record<string, string | null>[] };
    const page: Page = key.length
      ? await from.query<Record<string, string | null>>(
          `${select} ${
            last
              ? `where (${key.map(ident).join(', ')}) > (${key.map((_, i) => `$${i + 1}`).join(', ')})`
              : ''
          } order by ${key.map(ident).join(', ')} limit ${READ_ROWS}`,
          last ?? []
        )
      : await from.query<Record<string, string | null>>(
          `${select} order by ctid limit ${READ_ROWS} offset ${offset}`
        );
    if (!page.rows.length) break;
    for (let i = 0; i < page.rows.length; i += perInsert) {
      const rows = page.rows.slice(i, i + perInsert);
      const params: (string | null)[] = [];
      const values = rows.map(
        (row: Record<string, string | null>) =>
          `(${cols
            .map((c) => {
              params.push(row[c.name]);
              return `$${params.length}`;
            })
            .join(', ')})`
      );
      await to.query(
        `insert into ${ident(table)} (${names.join(', ')})${overriding} values ${values.join(', ')}`,
        params
      );
    }
    copied += page.rows.length;
    const end: Record<string, string | null> = page.rows[page.rows.length - 1];
    last = key.map((k) => end[`__key_${k}`]);
    offset += page.rows.length;
    if (page.rows.length < READ_ROWS) break;
  }
  return copied;
}

export interface Copied {
  /** Rows copied, by table. */
  tables: Record<string, number>;
  ms: number;
}

/**
 * Copies the PGlite database in `pgliteDir` into `to`, once. Does nothing when there is no PGlite
 * database, when the copy was done before, or when `to` already holds memory of its own (that is
 * noted, and never overwritten). `to` must have the schema already.
 */
export async function copyFromPglite(
  pgliteDir: string,
  to: Db,
  log: (line: string) => void
): Promise<Copied | null> {
  await to.exec(`create table if not exists migrated_from (
    source text primary key,
    at timestamptz not null default now(),
    tables jsonb not null
  )`);
  const done = await to.query(`select 1 from migrated_from where source = 'pglite'`);
  if (done.rows.length) return null;
  if (!existsSync(join(pgliteDir, 'PG_VERSION'))) return null;
  const own = await to.query<{ n: number }>(
    `select ((select count(*) from settings) + (select count(*) from events))::int as n`
  );
  if (own.rows[0].n > 0) {
    log('Postgres already holds memory of its own; the PGlite copy is left where it is');
    await to.query(`insert into migrated_from (source, tables) values ('pglite', $1)`, [
      JSON.stringify({ skipped: 'Postgres already held memory' })
    ]);
    return null;
  }

  const t0 = performance.now();
  log(`copying memory from PGlite (${pgliteDir}) into Postgres, once`);
  const from = await PGlite.create(pgliteDir, { extensions: { vector } });
  try {
    const result = await to.transaction(async (tx) => {
      // As the cluster's owner: foreign keys and triggers wait, so tables can come in any order.
      await tx.query(`set local session_replication_role = replica`);
      const there = new Set(await tables(tx));
      const counts: Record<string, number> = {};
      for (const table of await tables(from)) {
        if (!there.has(table) || table === 'migrated_from') continue;
        const targetCols = new Set((await columns(tx, table)).map((c) => c.name));
        const cols = (await columns(from, table)).filter((c) => targetCols.has(c.name));
        if (!cols.length) continue;
        const started = performance.now();
        const n = await copyTable(from, tx, table, cols);
        const expected = await count(from, table);
        const arrived = await count(tx, table);
        if (n !== expected || arrived !== expected)
          throw new Error(`${table}: ${expected} rows in PGlite, ${arrived} arrived`);
        // A sequence moves past the copied values, so the next row gets a new number.
        for (const c of cols.filter((x) => x.sequenced))
          await tx.query(
            `select setval(pg_get_serial_sequence($1, $2), m, true)
             from (select max(${ident(c.name)}) as m from ${ident(table)}) x where m is not null`,
            [`public.${ident(table)}`, c.name]
          );
        counts[table] = n;
        log(
          `  ${table}: ${n.toLocaleString()} rows (${Math.round(performance.now() - started)} ms)`
        );
      }
      await tx.query(`insert into migrated_from (source, tables) values ('pglite', $1)`, [
        JSON.stringify(counts)
      ]);
      return counts;
    });
    const ms = Math.round(performance.now() - t0);
    log(
      `copied ${Object.keys(result).length} tables in ${(ms / 1000).toFixed(1)} s; the PGlite folder is kept as it was`
    );
    return { tables: result, ms };
  } finally {
    await from.close();
  }
}
