// The calendar reader: every account added to the Mac's Calendar app (iCloud,
// Google, Exchange), from Calendar's own database, read-only, and only when the
// user turned the calendar on. Repeating events come back
// once per occurrence, from Calendar's own occurrence cache.
import { join } from 'node:path';
import { addDays, dayOf, floatingDay, startOfDay, type Day } from '@uuli/contract';
import { available, queryRows } from '@uuli/platform';
import { exists } from '../util/fs.ts';
import { APPLE_EPOCH_OFFSET } from '../util/sqlite.ts';

export const CALENDAR_DB = 'Library/Group Containers/group.com.apple.calendar/Calendar.sqlitedb';

interface EventFields {
  /** `<event row>:<start>`: one id per occurrence. */
  id: string;
  /** The event's own row, shared by every occurrence of a repeating event. */
  eventId: number;
  title: string;
  start: string;
  end: string;
  calendar: string;
  /** The account the calendar belongs to, as Calendar names it ("iCloud", an email, "Other"). */
  account?: string;
  location?: string;
  /** How many people are invited, the user included. 0 when it is just theirs. */
  people: number;
  repeats: boolean;
  /** A video link: Zoom, Meet, Teams. */
  call: boolean;
  /** The calendar's last change to this event, so the watcher can see an event move. */
  modified?: string;
  /** Declined or cancelled. */
  cancelled: boolean;
  /** Someone else organised it, so its title is their words and is fenced when sent to an AI. */
  invited: boolean;
}

/**
 * One occurrence. An all-day event is a day, not an instant: `day` is its first day, and `start`
 * and `end` are local midnights, so it falls on its own day in every zone.
 */
export type CalEvent = EventFields & ({ allDay: false } | { allDay: true; day: Day });

export type CalendarResult =
  { ok: true; events: CalEvent[] } | { ok: false; reason: 'missing' | 'denied' | 'other' };

const toApple = (d: Date) => Math.floor(d.getTime() / 1000 - APPLE_EPOCH_OFFSET);
const fromApple = (s: number) => new Date((s + APPLE_EPOCH_OFFSET) * 1000).toISOString();

/** The local day an event falls on: an all-day event's own day, a timed one's local start. */
export function eventDay(e: CalEvent): Day {
  return e.allDay ? e.day : dayOf(new Date(e.start));
}

/**
 * An all-day event's day and local midnights, from Calendar's floating times (its start is UTC
 * midnight of the day in any zone). Used for fresh reads and for older logged bodies.
 */
export function allDaySpan(start: string, end: string): { day: Day; start: string; end: string } {
  const day = floatingDay(start);
  // Rounded: Calendar may store the end a second before midnight. At least the one day.
  const days = Math.max(1, Math.round((Date.parse(end) - Date.parse(start)) / 86_400_000));
  return {
    day,
    start: startOfDay(day).toISOString(),
    end: startOfDay(addDays(day, days)).toISOString()
  };
}

/**
 * Whether this Calendar database has the organiser columns. Not every macOS version has them, and
 * a missing column fails the whole read, so the reader asks first. A failed check answers no.
 */
async function hasOrganiserColumns(db: string): Promise<boolean> {
  const r = await queryRows(
    db,
    `select exists(select 1 from pragma_table_info('CalendarItem') where name = 'organizer_id')
      and exists(select 1 from pragma_table_info('Participant') where name = 'is_self') as found`,
    { timeoutMs: 30_000 }
  );
  return r.ok && Number(r.rows[0]?.found) === 1;
}

/** Events that start between `from` and `to`, oldest first. */
export async function readCalendar(home: string, from: Date, to: Date): Promise<CalendarResult> {
  const db = join(home, CALENDAR_DB);
  if (!available('calendar') || !(await exists(db))) return { ok: false, reason: 'missing' };
  const knowsOrganiser = await hasOrganiserColumns(db);
  const organiser = knowsOrganiser
    ? '(select p.is_self from Participant p where p.ROWID = ci.organizer_id)'
    : 'null';
  const start = 'coalesce(o.occurrence_start_date, o.occurrence_date)';
  const sql = (
    withStore: boolean
  ) => `select o.event_id as id, ${start} as s, (ci.end_date - ci.start_date) as len,
      ci.summary as title, ci.all_day as allday, c.title as cal, ${withStore ? 'st.name' : 'null'} as store, l.title as loc,
      ci.has_recurrences as rec, ci.status as status, ci.last_modified as mod,
      coalesce(ci.conference_url, ci.conference_url_detected, '') as conf,
      (select count(*) from Participant p where p.owner_id = ci.ROWID) as people,
      (select p.status from Participant p where p.ROWID = ci.self_attendee_id) as mine,
      ${organiser} as organiser_is_self
    from OccurrenceCache o
    join CalendarItem ci on ci.ROWID = o.event_id
    join Calendar c on c.ROWID = ci.calendar_id
    ${withStore ? 'left join Store st on st.ROWID = c.store_id' : ''}
    left join Location l on l.ROWID = ci.location_id
    where ${start} between ${toApple(from)} and ${toApple(to)}
    order by ${start}`;
  let r = await queryRows(db, sql(true), { timeoutMs: 30_000 });
  // An older or partial database without the accounts' table reads as before.
  if (!r.ok && /no such (table|column)/i.test(r.error))
    r = await queryRows(db, sql(false), { timeoutMs: 30_000 });
  if (!r.ok) {
    if (/authori[sz]ation denied|unable to open|not permitted/i.test(r.error))
      return { ok: false, reason: 'denied' };
    return { ok: false, reason: 'other' };
  }
  const events: CalEvent[] = [];
  for (const row of r.rows) {
    const title = String(row.title ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!title) continue;
    const s = Number(row.s);
    const len = Math.max(0, Number(row.len) || 0);
    const conf = String(row.conf ?? '');
    const fields = {
      id: `${row.id}:${s}`,
      eventId: Number(row.id),
      title,
      calendar: String(row.cal ?? ''),
      ...(String(row.store ?? '').trim() ? { account: String(row.store).trim() } : {}),
      location: String(row.loc ?? '').trim() || undefined,
      people: Number(row.people) || 0,
      repeats: Number(row.rec) === 1,
      call: /zoom\.us|meet\.google|teams\.microsoft|webex|whereby|around\.co/i.test(conf),
      modified: row.mod ? fromApple(Number(row.mod)) : undefined,
      // Calendar status 3 is cancelled; the user's own participant status 3 is declined.
      cancelled: Number(row.status) === 3 || Number(row.mine) === 3,
      // An organiser that is not the user. Without organiser columns every title is fenced: an
      // unknown author is treated as another person.
      invited: !knowsOrganiser || Number(row.organiser_is_self ?? 1) === 0
    };
    const start = fromApple(s);
    const end = fromApple(s + len);
    events.push(
      Number(row.allday) === 1
        ? { ...fields, allDay: true, ...allDaySpan(start, end) }
        : { ...fields, allDay: false, start, end }
    );
  }
  return { ok: true, events };
}
