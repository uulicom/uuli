// Undo for every change to the list or the day. A writer copies the rows it may touch, makes the
// change, and holds an Undo handle. Taking it back restores only what nobody changed since.
// Copies live in process memory only and go after two minutes or a restart: a Discard's Undo must
// not keep what the user asked to forget.
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Db, Tx } from '@uuli/memory';
import { undo as undoTruth } from './truth/apply.ts';

/** The tables a change to the list or the day writes. Each keys its rows by `id`. */
type Table = 'keepers' | 'moments';

/** One row as Postgres writes it out as JSON, so it goes back in through the same types. */
type Row = Record<string, unknown>;

/** The rows a change may touch: a condition on one table, read before the change. */
export interface Touches {
  table: Table;
  where: string;
  params?: unknown[];
}

/** The rows of each table as they were before the change, by id. */
export type Copy = Map<Table, Map<string, Row>>;

/** What one Undo puts back: each table's rows before the change and as the change left them. */
type Held = { table: Table; before: Map<string, Row>; after: Map<string, Row> }[];

/** How long an Undo is held: well past the toast's 7 seconds. */
export const UNDO_KEEP_MS = 2 * 60_000;

/** Each handle's rows, and the truth layer's changes it also takes back. */
const held = new Map<string, { rows: Held; truth: number[] }>();

async function read(
  db: Db | Tx,
  table: Table,
  where: string,
  params: unknown[] = []
): Promise<Map<string, Row>> {
  // The table name is one of `Table`'s, never the caller's text.
  const r = await db.query<{ id: string; row: Row }>(
    `select t.id, to_jsonb(t) as row from ${table} t where ${where}`,
    params
  );
  return new Map(r.rows.map((x) => [x.id, x.row]));
}

const byIds = (db: Db | Tx, table: Table, ids: string[]) =>
  read(db, table, `t.id = any($1)`, [ids]);

/** Copies the rows a change may touch, before it runs. */
export async function copyBefore(db: Db, touches: Touches[]): Promise<Copy> {
  const copy: Copy = new Map();
  for (const t of touches) {
    const rows = copy.get(t.table) ?? new Map<string, Row>();
    for (const [id, row] of await read(db, t.table, t.where, t.params)) rows.set(id, row);
    copy.set(t.table, rows);
  }
  return copy;
}

/**
 * Holds the Undo for a change that has run (`made`: ids of rows it created; `truth`: the truth
 * layer's changes made with it, taken back with it through `undo`). Null when nothing changed.
 */
export async function holdUndo(
  db: Db,
  copy: Copy,
  made: Partial<Record<Table, string[]>> = {},
  truth: (number | null)[] = []
): Promise<string | null> {
  const change: Held = [];
  for (const table of new Set([...copy.keys(), ...(Object.keys(made) as Table[])])) {
    const before = copy.get(table) ?? new Map<string, Row>();
    const after = await byIds(db, table, [...before.keys(), ...(made[table] ?? [])]);
    const ids = new Set([...before.keys(), ...after.keys()]);
    if ([...ids].some((id) => !isDeepStrictEqual(before.get(id), after.get(id))))
      change.push({ table, before, after });
  }
  const changes = truth.filter((t): t is number => t !== null);
  if (!change.length && !changes.length) return null;
  const handle = randomUUID();
  held.set(handle, { rows: change, truth: changes });
  // Unref'd, so a held Undo never keeps the process alive.
  setTimeout(() => held.delete(handle), UNDO_KEEP_MS).unref();
  return handle;
}

/**
 * One Undo for several changes made one after another (`handles`, in the order made): it takes
 * them all back, the latest first, so each row returns to how it was before the first. Null when
 * none is held; a single handle is itself.
 */
export function joinUndo(handles: string[]): string | null {
  const got = handles.flatMap((h) => {
    const x = held.get(h);
    return x ? [{ h, x }] : [];
  });
  if (got.length <= 1) return got[0]?.h ?? null;
  for (const { h } of got) held.delete(h);
  const handle = randomUUID();
  held.set(handle, {
    // Rows are put back in this order: the latest change's first.
    rows: [...got].reverse().flatMap(({ x }) => x.rows),
    // The truth layer's changes are taken back newest first by `takeBack` itself.
    truth: got.flatMap(({ x }) => x.truth)
  });
  setTimeout(() => held.delete(handle), UNDO_KEEP_MS).unref();
  return handle;
}

/**
 * Takes a change back, once: columns still as the change left them revert, a deleted row returns
 * if still absent, a created row goes if unchanged. False for an unknown, used or expired handle.
 */
export async function takeBack(db: Db, handle: string): Promise<boolean> {
  const got = held.get(handle);
  held.delete(handle);
  if (!got) return false;
  const change = got.rows;
  let back = 0;
  // The truth layer's changes first, newest first: each puts back what it reached.
  for (const t of [...got.truth].reverse()) if (await undoTruth(t)) back++;
  // All or nothing, so a row is never left half put back.
  await db.transaction(async (tx) => {
    for (const { table, before, after } of change) {
      const now = await byIds(tx, table, [...new Set([...before.keys(), ...after.keys()])]);
      for (const id of new Set([...before.keys(), ...after.keys()])) {
        const was = before.get(id);
        const left = after.get(id);
        const is = now.get(id);
        if (was && left && is) {
          const cols = Object.keys(was).filter(
            (c) => !isDeepStrictEqual(was[c], left[c]) && isDeepStrictEqual(is[c], left[c])
          );
          if (!cols.length) continue;
          // Column names come from Postgres's own JSON of the row, never from a request.
          const list = cols.map((c) => `"${c}"`).join(', ');
          await tx.query(
            `update ${table} set (${list}) = (select ${list} from jsonb_populate_record(null::${table}, $1::jsonb)) where id = $2`,
            [JSON.stringify(was), id]
          );
          back++;
        } else if (was && !left && !is) {
          await tx.query(
            `insert into ${table} select * from jsonb_populate_record(null::${table}, $1::jsonb)`,
            [JSON.stringify(was)]
          );
          back++;
        } else if (!was && left && isDeepStrictEqual(is, left)) {
          await tx.query(`delete from ${table} where id = $1`, [id]);
          back++;
        }
      }
    }
  });
  return back > 0;
}
