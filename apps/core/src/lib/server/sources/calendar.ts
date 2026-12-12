// The calendar, read every two minutes while the watcher collects, with the user's yes. No cursor:
// every read logs the whole window again and its events leave the log after the processors, so a
// moved or cancelled event is seen as it is now.
import { DAY_MS, isDay, type JsonValue, type ReadContext, type UuliEvent } from '@uuli/contract';
import { allDaySpan, readCalendar, type CalEvent } from '@uuli/funnel';
import { available } from '@uuli/platform';
import type { DayKind } from '../processors/moments.ts';
import type { WindowSource } from './read.ts';

const SOURCE_ID = 'calendar.live';
/**
 * Logged once after each whole read, events or none, so the calendar ahead is replaced even when
 * the window came back empty. It holds a count only, and leaves the log with the events.
 */
export const CALENDAR_READ_KIND = 'calendar-read';
const EVERY_MINUTES = 2;
/** How far back a read looks: an event of the last two days still belongs to the day. */
const CALENDAR_BACK_MS = 2 * DAY_MS;
/** How far ahead a read looks: plans and dates still to come within the year and a bit. */
const CALENDAR_AHEAD_MS = 400 * DAY_MS;

/** An event's body: every field of the calendar's own event, absent ones left out. */
function eventBody(e: CalEvent): { [key: string]: JsonValue } {
  const { location, modified, ...rest } = e;
  return {
    ...rest,
    ...(location === undefined ? {} : { location }),
    ...(modified === undefined ? {} : { modified })
  };
}

/**
 * The `CalEvent` a logged `calendar-event` holds, or null when the body is not one. Older bodies
 * without an all-day day or `invited` still read: floating times become a day, and attendees mean
 * an invite.
 */
export function calendarEvent(event: UuliEvent): CalEvent | null {
  if (event.source !== SOURCE_ID || event.kind !== 'calendar-event') return null;
  const b = event.body;
  const str = (v: JsonValue | undefined) => (typeof v === 'string' ? v : undefined);
  const id = str(b.id);
  const title = str(b.title);
  const start = str(b.start);
  const end = str(b.end);
  const calendar = str(b.calendar);
  if (
    id === undefined ||
    title === undefined ||
    start === undefined ||
    end === undefined ||
    calendar === undefined ||
    typeof b.eventId !== 'number' ||
    typeof b.allDay !== 'boolean' ||
    typeof b.people !== 'number' ||
    typeof b.repeats !== 'boolean' ||
    typeof b.call !== 'boolean' ||
    typeof b.cancelled !== 'boolean' ||
    (b.invited !== undefined && typeof b.invited !== 'boolean') ||
    (b.day !== undefined && !isDay(b.day))
  )
    return null;
  const location = str(b.location);
  const modified = str(b.modified);
  const fields = {
    id,
    eventId: b.eventId,
    title,
    calendar,
    ...(location === undefined ? {} : { location }),
    people: b.people,
    repeats: b.repeats,
    call: b.call,
    ...(modified === undefined ? {} : { modified }),
    cancelled: b.cancelled,
    invited: typeof b.invited === 'boolean' ? b.invited : b.people > 0
  };
  if (!b.allDay) return { ...fields, allDay: false, start, end };
  return isDay(b.day)
    ? { ...fields, allDay: true, day: b.day, start, end }
    : { ...fields, allDay: true, ...allDaySpan(start, end) };
}

export const calendarSource = {
  id: SOURCE_ID,
  reads: "What is on your calendar from two days back to a year ahead, from the Mac's Calendar",
  runs: { everyMinutes: EVERY_MINUTES },
  rereadsWindow: true,
  async *read(ctx: ReadContext): AsyncIterable<UuliEvent> {
    // The Mac's Calendar store only; elsewhere the switch is greyed out.
    if (ctx.switches.calendar !== true || !available('calendar')) return;
    const now = ctx.now.getTime();
    const r = await readCalendar(
      ctx.home,
      new Date(now - CALENDAR_BACK_MS),
      new Date(now + CALENDAR_AHEAD_MS)
    );
    if (!r.ok) {
      // No calendar on this Mac is normal; anything else is a gap.
      if (r.reason !== 'missing')
        ctx.missed('Calendar', r.reason === 'denied' ? 'denied' : 'unreadable');
      return;
    }
    const seen = ctx.now.toISOString();
    for (const e of r.events)
      yield {
        id: `${SOURCE_ID}:${e.id}`,
        at: e.start,
        seen,
        source: SOURCE_ID,
        kind: 'calendar-event' satisfies DayKind,
        handles: e.location ? [e.calendar, e.location] : [e.calendar],
        body: eventBody(e)
      };
    yield {
      id: `${SOURCE_ID}:read@${seen}`,
      at: seen,
      seen,
      source: SOURCE_ID,
      kind: CALENDAR_READ_KIND,
      handles: [],
      body: { events: r.events.length }
    };
  }
} satisfies WindowSource;
