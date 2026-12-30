// The log: every event the door let in, in the order it arrived. `Memory` exposes these as its
// methods; they live here so the log's SQL sits in one file.
import { clearCalendarAhead } from './calendar.ts';
import { forgetClaims } from './claims.ts';
import type { Db } from './db.ts';
import type { EventId, JsonValue, RawItem, SourceKind, UuliEvent } from '@uuli/contract';

/** An event as the log holds it: with its place in the order it arrived. */
export type LoggedEvent = UuliEvent & { seq: number };

export interface EventQuery {
  /** A source matches itself and its live readers: `browser` matches `browser.visits` too. */
  sources?: string[];
  kinds?: string[];
  /** ISO 8601, on the event's own time. */
  from?: string;
  to?: string;
  afterSeq?: number;
  /** Stop at this place, including the event there, even when the log grows. */
  throughSeq?: number;
  limit?: number;
}

/** The latest scan event for one scanned item. A `gone` row has no item. */
export interface SnapshotRow {
  source: string;
  itemId: string;
  item: RawItem | null;
  gone: boolean;
  at: string;
  seq: number;
}

export interface SourceSummary {
  /** The scan kind a source id starts with: `browser` for `browser.visits`. */
  source: string;
  events: number;
  moments: number;
  /** The pieces of the user's own writing this kind owns. */
  writing: number;
}

interface EventRow {
  seq: number;
  id: string;
  at: Date;
  seen: Date;
  source: string;
  kind: string;
  handles: string[];
  body: { [key: string]: JsonValue };
}

// `$n` is a text[] of source ids; the clause matches each id and the ids under it.
const sourceIn = (n: number): string =>
  `exists (select 1 from unnest($${n}::text[]) s where source = s or starts_with(source, s || '.'))`;

const toEvent = (r: EventRow): LoggedEvent => ({
  // Every row was written from a UuliEvent, whose id has the `<source>:<native id>` shape.
  id: r.id as EventId,
  at: r.at.toISOString(),
  seen: r.seen.toISOString(),
  source: r.source,
  kind: r.kind,
  handles: r.handles,
  body: r.body,
  seq: r.seq
});

/**
 * Adds events to the log. An id already logged keeps its place and takes the new body, so a
 * re-read of a message puts back the text the processors took out. `allowedBy` is not kept.
 * Returns how many rows were new, not how many were refreshed.
 */
export async function appendEvents(
  db: Db,
  events: UuliEvent[],
  onScanError?: ScanError
): Promise<number> {
  if (events.length === 0) return 0;
  let inserted = 0;
  // In transactions of a few hundred, so a first read of a year of messages lets a
  // request waiting on the database in between. Callers hold the log's turn, so no other writer
  // interleaves, and a re-append keeps each id's place, so a read cut short is whole next time.
  for (let i = 0; i < events.length; i += APPEND_CHUNK)
    inserted += await appendChunk(db, events.slice(i, i + APPEND_CHUNK), onScanError);
  return inserted;
}

/** How many events one transaction appends. */
const APPEND_CHUNK = 300;

export type ScanError = (event: UuliEvent, code: unknown, skipped: boolean) => void;
const rowErrors = new Set(['22001', '22003', '22007', '22008', '22021', '22P02', '22P05']);

async function appendChunk(db: Db, events: UuliEvent[], onScanError?: ScanError): Promise<number> {
  if (!onScanError) return writeChunk(db, events);
  let total = 0;
  // Only retry after rollback. Replay the good prefix once and continue after
  // the rejected item. Failures outside a row write must always propagate.
  let start = 0;
  while (start < events.length) {
    const failure: { event?: UuliEvent; error?: unknown } = {};
    try {
      return total + (await writeChunk(db, events.slice(start), failure));
    } catch (error) {
      if (!failure.event || failure.error !== error) throw error;
      const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
      const skip = failure.event.kind === 'item' && typeof code === 'string' && rowErrors.has(code);
      onScanError(failure.event, code, skip);
      if (!skip) throw error;
      const index = events.indexOf(failure.event, start);
      if (index > start) total += await writeChunk(db, events.slice(start, index));
      start = index + 1;
    }
  }
  return total;
}

async function writeChunk(
  db: Db,
  events: UuliEvent[],
  failure?: { event?: UuliEvent; error?: unknown }
): Promise<number> {
  let inserted = 0;
  await db.transaction(async (tx) => {
    for (const e of events) {
      try {
        const r = await tx.query<{ inserted: boolean }>(
          `insert into events (id, at, seen, source, kind, handles, body)
         values ($1, $2, $3, $4, $5, $6, $7::jsonb)
         on conflict (id) do update set body = excluded.body
         where events.body is distinct from excluded.body
         returning (xmax = 0) as inserted`,
          [e.id, e.at, e.seen, e.source, e.kind, e.handles, JSON.stringify(e.body)]
        );
        if (r.rows[0]?.inserted) inserted++;
      } catch (error) {
        if (failure) {
          failure.event = e;
          failure.error = error;
        }
        throw error;
      }
    }
  });
  return inserted;
}

/** Which of these event ids the log holds. */
export async function loggedIds(db: Db, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const r = await db.query<{ id: string }>(`select id from events where id = any($1)`, [ids]);
  return new Set(r.rows.map((x) => x.id));
}

/** Takes the text out of events of these kinds up to `uptoSeq`. Returns how many changed. */
export async function stripText(db: Db, kinds: string[], uptoSeq: number): Promise<number> {
  const r = await db.query(
    `update events set body = body - 'text' where kind = any($1) and seq <= $2 and body ? 'text'`,
    [kinds, uptoSeq]
  );
  return r.affectedRows ?? 0;
}

/** Takes the text out of the named events, wherever they are in the log. Returns how many. */
export async function stripTextOf(db: Db, ids: string[]): Promise<number> {
  if (!ids.length) return 0;
  const r = await db.query(
    `update events set body = body - 'text' where id = any($1) and body ? 'text'`,
    [ids]
  );
  return r.affectedRows ?? 0;
}

/** Deletes events of one kind up to `uptoSeq`. Returns how many went. */
export async function pruneEvents(db: Db, kind: string, uptoSeq: number): Promise<number> {
  const r = await db.query(`delete from events where kind = $1 and seq <= $2`, [kind, uptoSeq]);
  return r.affectedRows ?? 0;
}

/** Deletes the events with these ids. Returns how many went. */
export async function deleteEvents(db: Db, ids: string[]): Promise<number> {
  if (ids.length === 0) return 0;
  const r = await db.query(`delete from events where id = any($1)`, [ids]);
  return r.affectedRows ?? 0;
}

/** The rows `purgeRows` takes, by id, from the log, the day's moments and the app history. */
export interface PurgedRows {
  events: string[];
  moments: string[];
  appHistory: string[];
}

/**
 * Deletes the named log events, moments and app history rows in one transaction, so a purge
 * never leaves one place emptied and another not. Returns how many went from each.
 */
export async function purgeRows(
  db: Db,
  rows: PurgedRows
): Promise<{ events: number; moments: number; appHistory: number }> {
  return db.transaction(async (tx) => {
    const e = await tx.query(`delete from events where id = any($1)`, [rows.events]);
    const m = await tx.query(`delete from moments where id = any($1)`, [rows.moments]);
    const a = await tx.query(`delete from app_history where id = any($1)`, [rows.appHistory]);
    return {
      events: e.affectedRows ?? 0,
      moments: m.affectedRows ?? 0,
      appHistory: a.affectedRows ?? 0
    };
  });
}

/** Events in the order they arrived. */
export async function events(db: Db, q: EventQuery): Promise<LoggedEvent[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  const add = (clause: (n: number) => string, value: unknown) => {
    params.push(value);
    where.push(clause(params.length));
  };
  if (q.sources) add(sourceIn, q.sources);
  if (q.kinds) add((n) => `kind = any($${n})`, q.kinds);
  if (q.from) add((n) => `at >= $${n}`, q.from);
  if (q.to) add((n) => `at <= $${n}`, q.to);
  if (q.afterSeq !== undefined) add((n) => `seq > $${n}`, q.afterSeq);
  if (q.throughSeq !== undefined) add((n) => `seq <= $${n}`, q.throughSeq);
  params.push(q.limit ?? null);
  const r = await db.query<EventRow>(
    `select seq, id, at, seen, source, kind, handles, body from events
     ${where.length ? 'where ' + where.join(' and ') : ''}
     order by seq limit $${params.length}`,
    params
  );
  return r.rows.map(toEvent);
}

/** The newest event's place in the log, or 0 when it is empty. */
export async function headSeq(db: Db): Promise<number> {
  const r = await db.query<{ seq: number }>(`select coalesce(max(seq), 0) as seq from events`);
  return r.rows[0].seq;
}

/** The latest scan event per scanned item of these sources. Live events carry no `itemId`. */
export async function snapshot(db: Db, sources: string[]): Promise<SnapshotRow[]> {
  const r = await db.query<{
    source: string;
    itemId: string;
    item: RawItem | null;
    gone: boolean;
    at: Date;
    seq: number;
  }>(
    `select distinct on (body->>'itemId')
       source, body->>'itemId' as "itemId",
       case when kind = 'gone' then null else body->'item' end as item,
       kind = 'gone' as gone, at, seq
     from events
     where body ? 'itemId' and ${sourceIn(1)}
     order by body->>'itemId', seq desc`,
    [sources]
  );
  return r.rows.map((x) => ({ ...x, at: x.at.toISOString() }));
}

/**
 * What the log, the day and the user's writing hold, per scan kind. `writingKinds` names the scan
 * kind that owns each writing source; the refresh before a writing request keeps writing with no
 * scan, so a kind can hold writing alone and must still count as read.
 */
export async function sourceSummary(
  db: Db,
  writingKinds: Readonly<Record<string, SourceKind>>
): Promise<SourceSummary[]> {
  const r = await db.query<SourceSummary>(
    `with e as (select split_part(source, '.', 1) as source, count(*)::int as n from events group by 1),
     m as (select source, count(*)::int as n from moments group by 1),
     w as (
       select k.kind as source, count(*)::int as n
       from writing w join unnest($1::text[], $2::text[]) as k(own, kind) on k.own = w.source
       group by 1),
     s as (select source from e union select source from m union select source from w)
     select s.source, coalesce(e.n, 0) as events, coalesce(m.n, 0) as moments,
            coalesce(w.n, 0) as writing
     from s left join e using (source) left join m using (source) left join w using (source)
     order by 1`,
    [Object.keys(writingKinds), Object.values(writingKinds)]
  );
  return r.rows;
}

/** What Forget took from one source, by place. */
export interface ForgotFromSource {
  events: number;
  moments: number;
  writing: number;
  passages: number;
  /** Claims read from it, or of Uuli's resting on it alone (never the user's own). */
  claims: number;
  /** Calendar occurrences ahead: all of them, for the calendar. */
  calendar: number;
}

/**
 * Deletes, in one transaction, what one source read: its events and those of its live readers,
 * its moments, the writing pieces of the given writing sources, its passages, the claims that
 * rest on it alone and, for the calendar, every occurrence ahead.
 */
export async function forgetSource(
  db: Db,
  kind: SourceKind,
  writingSources: string[]
): Promise<ForgotFromSource> {
  return db.transaction(async (tx) => {
    const e = await tx.query(`delete from events where ${sourceIn(1)}`, [[kind]]);
    const m = await tx.query(`delete from moments where source = $1`, [kind]);
    const w = await tx.query(`delete from writing where source = any($1)`, [writingSources]);
    // The full text it read goes with it.
    const p = await tx.query(`delete from passages where source = $1`, [kind]);
    const claims = await forgetClaims(tx, kind);
    const calendar = kind === 'calendar' ? await clearCalendarAhead(tx) : 0;
    return {
      events: e.affectedRows ?? 0,
      moments: m.affectedRows ?? 0,
      writing: w.affectedRows ?? 0,
      passages: p.affectedRows ?? 0,
      claims,
      calendar
    };
  });
}
