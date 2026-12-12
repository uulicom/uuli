// The calendar ahead: on each whole calendar read, every occurrence from two days back to 120 days
// ahead replaces what `calendar_ahead` held (docs/decisions/2026-12-07_one-truth-layer.md). The
// door already guarded each event. Repeats come one row per occurrence from Calendar's own
// occurrence cache, each tied to its series, so the truth layer reads every week of a weekly event.
import { DAY_MS, type UuliEvent } from '@uuli/contract';
import { itemId, type CalEvent } from '@uuli/funnel';
import { memory, type CalendarAheadRow, type LoggedEvent } from '@uuli/memory';
import { CALENDAR_READ_KIND, calendarEvent } from '../sources/calendar.ts';
import { noticeMovedInKept } from '../truth/moved.ts';
import { collectingState } from './moments.ts';
import type { CoreProcessor } from './run.ts';

/** How far back the store keeps an occurrence: an event of the last two days still matters. */
export const AHEAD_BACK_DAYS = 2;

/** Where the calendar ahead begins for a read at `at`: `AHEAD_BACK_DAYS` before it. */
export const aheadFrom = (at: Date): Date => new Date(at.getTime() - AHEAD_BACK_DAYS * DAY_MS);
/** How far ahead it keeps one. */
export const AHEAD_DAYS = 120;

/** One occurrence as the store keeps it. */
export function aheadRow(e: CalEvent, readAt: string): CalendarAheadRow {
  return {
    id: `${e.eventId}@${new Date(e.start).toISOString()}`,
    series: e.repeats ? String(e.eventId) : null,
    title: e.title,
    at: e.start,
    end: e.end,
    allDay: e.allDay,
    day: e.allDay ? e.day : null,
    calendar: e.calendar || null,
    location: e.location ?? null,
    invited: e.invited,
    cancelled: e.cancelled,
    people: e.people,
    readAt,
    // The scan keeps the same occurrence as a Memory node; a press on its line binds by this id.
    node: itemId({ source: 'calendar', kind: 'upcoming', key: e.id })
  };
}

/**
 * The occurrences of the newest read in `events` that fall in its window. Each read logs the whole
 * window with one `seen` time, then its mark (`calendar-read`), so the newest group is a whole
 * read, and a read whose window came back empty still empties the store; older groups are passed
 * over.
 */
export function newestRead(
  events: UuliEvent[]
): { readAt: string; from: Date; to: Date; rows: CalendarAheadRow[] } | null {
  if (!events.length) return null;
  const readAt = events.reduce((a, e) => (e.seen > a ? e.seen : a), events[0].seen);
  const at = Date.parse(readAt);
  const from = new Date(at - AHEAD_BACK_DAYS * DAY_MS);
  const to = new Date(at + AHEAD_DAYS * DAY_MS);
  const rows = new Map<string, CalendarAheadRow>();
  for (const e of events) {
    if (e.seen !== readAt) continue;
    const ev = calendarEvent(e);
    if (!ev) continue;
    const start = Date.parse(ev.start);
    if (start < from.getTime() || start >= to.getTime()) continue;
    const row = aheadRow(ev, readAt);
    rows.set(row.id, row);
  }
  return { readAt, from, to, rows: [...rows.values()] };
}

async function run(events: LoggedEvent[], now: Date): Promise<void> {
  const read = newestRead(
    events.filter((e) => e.kind === 'calendar-event' || e.kind === CALENDAR_READ_KIND)
  );
  if (!read) return;
  const mem = await memory();
  await mem.replaceCalendarAhead({
    from: read.from.toISOString(),
    to: read.to.toISOString(),
    readAt: read.readAt,
    rows: read.rows
  });
  // Messages read before this calendar saw no events to move: read the last two weeks again, while
  // the watcher collects, as the list does (2026-12-08_a-message-moves-an-event-in-any-order.md).
  if (!(await collectingState(now))) return;
  await noticeMovedInKept(mem.db, now).catch((e: unknown) =>
    console.error('uuli: the messages that move events could not be read again', e)
  );
}

/**
 * Keeps `calendar_ahead` to the last whole read, then reads the last two weeks of messages again for
 * moves. Runs whenever the calendar was read.
 */
export const calendarAhead: CoreProcessor = {
  id: 'uuli.calendar-ahead',
  listens: ['calendar-event', CALENDAR_READ_KIND],
  active: async () => true,
  run
};
