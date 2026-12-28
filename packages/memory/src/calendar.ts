// The calendar ahead: every occurrence from two days back to 120 days ahead, repeats one row each,
// replaced whole on each calendar read (docs/decisions/2026-12-07_one-truth-layer.md). The core's
// calendar-ahead processor is the one writer; the truth layer the one reader for screens and
// prompts. `Memory` exposes these as its methods.
import type { Day } from '@uuli/contract';
import type { Db, Tx } from './db.ts';

/** The setting that says which window the last read covered and when it was read. */
export const CALENDAR_READ = 'calendar-ahead';

export interface CalendarAheadRow {
  /** `<calendar event id>@<start ISO>`. */
  id: string;
  /** The repeating event's id; null for a one-off. */
  series: string | null;
  title: string;
  /** The start, ISO 8601; an all-day occurrence starts at its local midnight. */
  at: string;
  end: string | null;
  allDay: boolean;
  /** An all-day occurrence's first day. */
  day: Day | null;
  calendar: string | null;
  location: string | null;
  /** Someone else organised it, so its title is their words. */
  invited: boolean;
  /** Declined or cancelled. */
  cancelled: boolean;
  people: number;
  readAt: string;
  /** The scan's Memory node for the same occurrence, when known. */
  node?: string | null;
}

/** The window the last whole read covered, and when it was read. */
export interface CalendarRead {
  from: string;
  to: string;
  readAt: string;
}

interface Row {
  id: string;
  series: string | null;
  title: string;
  at: Date;
  end_at: Date | null;
  all_day: boolean;
  day: Day | null;
  calendar: string | null;
  location: string | null;
  invited: boolean;
  cancelled: boolean;
  people: number;
  read_at: Date;
  latest_read: Date | null;
  node: string | null;
}

const toRow = (r: Row): CalendarAheadRow => ({
  id: r.id,
  series: r.series,
  title: r.title,
  at: r.at.toISOString(),
  end: r.end_at?.toISOString() ?? null,
  allDay: r.all_day,
  day: r.day,
  calendar: r.calendar,
  location: r.location,
  invited: r.invited,
  cancelled: r.cancelled,
  people: r.people,
  readAt: (r.latest_read ?? r.read_at).toISOString(),
  node: r.node ?? null
});

/**
 * Replaces the table with one read's occurrences and records the window it covered, in one
 * transaction, so a reader never sees half a read.
 */
export async function replaceCalendarAhead(
  db: Db,
  read: CalendarRead & { rows: CalendarAheadRow[] }
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.query(`delete from calendar_ahead where not (id = any($1::text[]))`, [
      read.rows.map((r) => r.id)
    ]);
    for (const r of read.rows)
      await tx.query(
        `insert into calendar_ahead (id, series, title, at, end_at, all_day, day, calendar,
           location, invited, cancelled, people, read_at, node)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
         on conflict (id) do update set series = excluded.series, title = excluded.title,
           at = excluded.at, end_at = excluded.end_at, all_day = excluded.all_day,
           day = excluded.day, calendar = excluded.calendar, location = excluded.location,
           invited = excluded.invited, cancelled = excluded.cancelled, people = excluded.people,
           read_at = excluded.read_at, node = excluded.node
           where (to_jsonb(calendar_ahead) - 'read_at') is distinct from (to_jsonb(excluded) - 'read_at')`,
        [
          r.id,
          r.series,
          r.title,
          r.at,
          r.end,
          r.allDay,
          r.day,
          r.calendar,
          r.location,
          r.invited,
          r.cancelled,
          r.people,
          r.readAt,
          r.node ?? null
        ]
      );
    const value: CalendarRead = { from: read.from, to: read.to, readAt: read.readAt };
    await tx.query(
      `insert into settings (key, value) values ($1, $2::jsonb)
       on conflict (key) do update set value = excluded.value where settings.value is distinct from excluded.value`,
      [CALENDAR_READ, JSON.stringify(value)]
    );
  });
}

// Every occurrence belongs to the last whole read. Advance that clock once, even
// when thousands of otherwise identical occurrences retain their old physical rows.
const occurrences = `select *, (select (value->>'readAt')::timestamptz from settings
  where key = '${CALENDAR_READ}') as latest_read from calendar_ahead`;

/**
 * Occurrences that overlap `from` to `to`, soonest first, or those named by id. An occurrence
 * with no end counts at its start.
 */
export async function calendarAhead(
  db: Tx,
  q: { from: Date; to: Date } | { ids: string[] } | { series: string[] } | { nodes: string[] }
): Promise<CalendarAheadRow[]> {
  if ('nodes' in q) {
    const r = await db.query<Row>(`${occurrences} where node = any($1) order by at, id`, [q.nodes]);
    return r.rows.map(toRow);
  }
  const r =
    'ids' in q
      ? await db.query<Row>(`${occurrences} where id = any($1) order by at, id`, [q.ids])
      : 'series' in q
        ? await db.query<Row>(`${occurrences} where series = any($1) order by at, id`, [q.series])
        : await db.query<Row>(
            `${occurrences} where at < $2 and coalesce(end_at, at) >= $1
             order by at, id`,
            [q.from.toISOString(), q.to.toISOString()]
          );
  return r.rows.map(toRow);
}

/** The window the last read covered, or null when the calendar was never read or was forgotten. */
export async function calendarRead(db: Tx): Promise<CalendarRead | null> {
  const r = await db.query<{ value: CalendarRead }>(`select value from settings where key = $1`, [
    CALENDAR_READ
  ]);
  return r.rows[0]?.value ?? null;
}

/**
 * Deletes the scan's Memory node for each occurrence named (`calendar_ahead` ids), as the row names
 * it: once Uuli moved, renamed or took off that occurrence, the node says the calendar as the scan
 * read it, and every reader of Memory would say that old copy. Returns how many went. Only nodes of
 * the scan's coming-up kind, so no other node can go by a wrong id.
 */
export async function forgetScanCopies(db: Tx, ids: string[]): Promise<number> {
  if (!ids.length) return 0;
  const r = await db.query(
    `delete from nodes where source = 'calendar' and kind = 'upcoming' and type = 'item'
       and id in (select node from calendar_ahead where id = any($1) and node is not null)`,
    [ids]
  );
  return r.affectedRows ?? 0;
}

/**
 * The scan keeps each calendar title once, as a passage dated by the first occurrence it read
 * (`kind = 'event'`). When Uuli changed that occurrence, the passage said the old time or title to
 * recall and search. A move keeps the title and its embedding, so the passage and its node take
 * the new start; a rename or a removal deletes them, and the next scan reads the title again.
 * Returns how many passages changed.
 */
export async function settleScanTitle(
  db: Db,
  before: { title: string; at: string },
  after: { title: string; at: string } | null
): Promise<number> {
  return db.transaction(async (tx) => {
    const found = await tx.query<{ id: string; item: string }>(
      `select id, item from passages where source = 'calendar' and kind = 'event'
         and at = $1::timestamptz and lower(text) = lower($2)`,
      [before.at, before.title]
    );
    if (!found.rows.length) return 0;
    const ids = found.rows.map((r) => r.id);
    const items = [...new Set(found.rows.map((r) => r.item))];
    if (after && after.title.toLowerCase() === before.title.toLowerCase()) {
      await tx.query(`update passages set at = $2::timestamptz where id = any($1)`, [
        ids,
        after.at
      ]);
      await tx.query(
        `update nodes set at = $2::timestamptz where id = any($1) and source = 'calendar' and kind = 'event'`,
        [items, after.at]
      );
    } else {
      await tx.query(`delete from passages where id = any($1)`, [ids]);
      await tx.query(
        `delete from nodes where id = any($1) and source = 'calendar' and kind = 'event'`,
        [items]
      );
    }
    return ids.length;
  });
}

export async function deleteCalendarAhead(db: Tx, ids: string[]): Promise<number> {
  if (!ids.length) return 0;
  const r = await db.query(`delete from calendar_ahead where id = any($1)`, [ids]);
  return r.affectedRows ?? 0;
}

/** Empties the table and forgets the window: Forget on Calendar, inside its transaction. */
export async function clearCalendarAhead(tx: Tx): Promise<number> {
  const r = await tx.query(`delete from calendar_ahead`);
  await tx.query(`delete from settings where key = $1`, [CALENDAR_READ]);
  return r.affectedRows ?? 0;
}
