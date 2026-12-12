// Calendar: the shape of your week, what repeats and what is coming, from the Mac's Calendar
// (every account added there). Only with the calendar switch on, and Full Disk Access.
//
// Items: one per repeating commitment, one for the week's shape, one per calendar, one per event
// coming up. An event's title is kept as it is; no code reads it for what kind of time it is.
// Event titles become topic bodies, guarded and clustered on the Mac.
import { weekdayOf, WEEKDAYS, type RawItem } from '@uuli/contract';
import { eventDay, readCalendar, type CalEvent } from '../calendar/read.ts';
import { fmt } from '../util/fs.ts';
import { groupBy } from '../util/group.ts';
import { ScanSkipped, type ScanContext, type Scanner } from '../types.ts';

const BACK_DAYS = 120;
const AHEAD_DAYS = 90;
/** How far ahead each repeat of a repeating event is an item of its own. */
const SOON_DAYS = 14;

const hours = (e: CalEvent) =>
  e.allDay ? 0 : (new Date(e.end).getTime() - new Date(e.start).getTime()) / 3_600_000;

/** What is coming, one item per event, on the event's own local day. */
export function upcomingItem(e: CalEvent): RawItem {
  return {
    source: 'calendar',
    kind: 'upcoming',
    key: e.id,
    label: e.title,
    text: `Coming up on ${eventDay(e)}: "${e.title}"${e.people > 1 ? ` with ${e.people - 1} others` : ''}.`,
    weight: 1,
    at: e.start,
    // Someone else organised it: its title is their words, so it leaves the Mac only fenced.
    facts: { allDay: e.allDay, invited: e.invited }
  };
}

export const calendarScanner: Scanner = {
  kind: 'calendar',
  label: 'Calendar',
  reads:
    'Your calendar: how full your week is, what repeats, and what is coming up. Understood on this Mac.',
  async run(ctx: ScanContext): Promise<RawItem[]> {
    if (!ctx.deep.calendar) throw new ScanSkipped('Calendar is off');
    const from = new Date(ctx.now.getTime() - BACK_DAYS * 86_400_000);
    const to = new Date(ctx.now.getTime() + AHEAD_DAYS * 86_400_000);
    const r = await readCalendar(ctx.home, from, to);
    if (!r.ok)
      throw new ScanSkipped(
        r.reason === 'denied' ? 'Needs Full Disk Access to read the calendar' : 'No calendar found'
      );
    const events = r.events.filter((e) => !e.cancelled);
    if (!events.length) throw new ScanSkipped('The calendar is empty');
    const now = ctx.now.toISOString();
    const past = events.filter((e) => e.start < now);
    const ahead = events.filter((e) => e.start >= now);
    const items: RawItem[] = [];

    // Commitments that repeat (the same event, three or more times in the window).
    const repeating = [
      ...groupBy(
        events.filter((e) => e.repeats),
        (e) => e.eventId
      )
    ]
      .filter(([, list]) => list.length >= 3)
      .sort((a, b) => b[1].length - a[1].length)
      .slice(0, 15);
    for (const [id, list] of repeating) {
      const e = list[0];
      const day = groupBy(list, (x) => weekdayOf(eventDay(x)));
      const usual = [...day].sort((a, b) => b[1].length - a[1].length)[0][0];
      items.push({
        source: 'calendar',
        kind: 'recurring',
        key: String(id),
        label: e.title,
        text: `A repeating event on the calendar, "${e.title}", usually on ${WEEKDAYS[usual]}s${e.allDay ? '' : ` at ${new Date(e.start).getHours()}:00`}: ${fmt(list.length)} times in the window.`,
        weight: list.length,
        // One invited time in the series makes its title someone else's words.
        facts: {
          times: list.length,
          weekday: WEEKDAYS[usual],
          invited: list.some((x) => x.invited)
        }
      });
    }

    // The shape of a week (timed events in the past).
    const timed = past.filter((e) => !e.allDay);
    if (timed.length >= 5) {
      const perDay = WEEKDAYS.map(
        (_, d) => timed.filter((e) => weekdayOf(eventDay(e)) === d).length
      );
      const busiest = WEEKDAYS[perDay.indexOf(Math.max(...perDay))];
      const weeks = BACK_DAYS / 7;
      const perWeek = timed.reduce((s, e) => s + hours(e), 0) / weeks;
      const starts = timed.map((e) => new Date(e.start).getHours()).sort((a, b) => a - b);
      items.push({
        source: 'calendar',
        kind: 'week-shape',
        key: 'week',
        label: 'Your week',
        text: `About ${fmt(perWeek)} hours a week on the calendar; busiest on ${busiest}s; the day's first event usually around ${starts[Math.floor(starts.length * 0.2)]}:00; ${fmt(timed.filter((e) => e.people > 1).length)} with other people, ${fmt(timed.filter((e) => e.call).length)} on a call.`,
        weight: timed.length,
        facts: Object.fromEntries(WEEKDAYS.map((w, i) => [w.slice(0, 3).toLowerCase(), perDay[i]]))
      });
    }

    // Each calendar, so "Family" and "Work" calendars say something themselves.
    for (const [cal, list] of groupBy(events, (e) => e.calendar)) {
      if (!cal) continue;
      items.push({
        source: 'calendar',
        kind: 'calendar',
        key: cal,
        label: cal,
        text: `The "${cal}" calendar: ${fmt(list.length)} events in the window.`,
        weight: list.length,
        // Which account it is in: a signal the life buckets are found from.
        ...(list[0].account ? { facts: { account: list[0].account } } : {})
      });
    }

    // What is coming (one item each, for search, a week's plan and the reveal's "next" beats): the
    // one-offs and shared repeats, and every repeat of the next two weeks, so a week holds them all.
    const soon = new Date(ctx.now.getTime() + SOON_DAYS * 86_400_000).toISOString();
    const once = ahead.filter((x) => !x.repeats || x.people > 1).slice(0, 40);
    const repeats = ahead.filter((x) => x.repeats && x.people <= 1 && x.start < soon);
    for (const e of [...once, ...repeats]) items.push(upcomingItem(e));

    // Titles for topics.
    const seen = new Set<string>();
    for (const e of events) {
      const t = e.title.toLowerCase();
      if (seen.has(t) || t.length < 4) continue;
      seen.add(t);
      items.push({
        source: 'calendar',
        kind: 'event',
        key: `title:${t}`,
        label: 'Calendar event',
        text: 'Calendar event',
        weight: 1,
        at: e.start,
        body: e.title
      });
    }
    return items;
  },
  summarize(items) {
    const calendars = items.filter((i) => i.kind === 'calendar');
    const n = calendars.reduce((s, i) => s + i.weight, 0);
    return `Read ${fmt(n)} calendar events`;
  }
};
