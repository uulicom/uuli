import { json } from '@sveltejs/kit';
import { DAY_START_HOUR, dayOf, isDay, userDayBounds, userDayStart } from '@uuli/contract';
import { isAway } from '@uuli/funnel';
import { memory } from '@uuli/memory';
import { orderList } from '#lib/server/order/index.ts';
import { aheadFrom } from '#lib/server/processors/calendar-ahead.ts';
import type { EventNow } from '#lib/server/truth/now.ts';
import { factSheet } from '#lib/server/truth/sheet.ts';
import { dayMoments, type Moment } from '#lib/server/watch/moment.ts';

/**
 * A calendar occurrence as the day shows it, as it stands in the truth layer: at the time the user
 * told Uuli where they did. None they are not going to, and none cancelled.
 */
const momentOf = (e: EventNow): Moment => ({
  id: e.ref,
  at: e.at,
  source: 'calendar',
  app: null,
  kind: 'event',
  title: e.title!,
  detail: null,
  who: null,
  conversation: null,
  from_me: false,
  minutes: e.allDay || !e.end ? null : Math.round((Date.parse(e.end) - Date.parse(e.at)) / 60_000)
});

/**
 * One user day (4 AM to 4 AM) as it happened, and what Uuli kept from it: `?date=YYYY-MM-DD`, or
 * the day the user is in now (`current`, which after midnight still holds the small hours). A
 * date that is not a day is refused, never read as today. `today` is the calendar's date, which
 * every day word on the page counts from, as Home and Your list do. The list and the calendar
 * read as the truth layer holds them; a day older than the calendar ahead keeps the events noted
 * as they happened.
 */
export async function GET({ url }) {
  const now = new Date();
  const current = dayOf(userDayStart(now));
  const today = dayOf(now);
  const asked = url.searchParams.get('date');
  const day = asked === null ? current : isDay(asked) ? asked : null;
  if (day === null) return json({ error: 'a date as YYYY-MM-DD expected' }, { status: 400 });
  const { from, to } = userDayBounds(day);
  const db = (await memory()).db;
  const ahead = from >= aheadFrom(now);
  const noted = await dayMoments(db, from, to);
  // The day's list rows and occurrences are its fact sheet, the one every answer about it reads
  // (docs/decisions/2026-12-09_every-answer-reads-one-fact-sheet.md).
  const sheet = await factSheet(now, { from, to }, { day });
  const evs = sheet.events.filter((e) => e.on && e.going !== false && e.title).map(momentOf);
  const moments = ahead
    ? [...noted.filter((m) => m.kind !== 'event'), ...evs].sort(
        (a, b) => Date.parse(a.at) - Date.parse(b.at)
      )
    : noted;
  const keepers = sheet.items
    .map((i) => i.row)
    .sort((a, b) => new Date(a.due ?? a.found).getTime() - new Date(b.due ?? b.found).getTime());
  // Kept from the day shows what the order shows: an item it keeps quiet stays quiet here too.
  const { ordered } = await orderList(now);
  const quiet = new Set(ordered.items.filter((p) => p.place === 'quiet').map((p) => p.id));
  const days = await db.query<{ day: string; n: number }>(
    // Days as the user lives them: on this Mac's clock, and a moment before DAY_START_HOUR on the
    // day before, as `userDayStart` counts it.
    `select to_char((at at time zone $1) - make_interval(hours => $2), 'YYYY-MM-DD') as day,
       count(*)::int as n from moments group by 1 order by 1 desc limit 30`,
    [Intl.DateTimeFormat().resolvedOptions().timeZone, DAY_START_HOUR]
  );
  return json({
    day,
    today,
    current,
    date: from.toISOString(),
    // The lock screen was once noted as an app; it is time away, not a stretch in an app.
    moments: moments.filter((m) => !(m.kind === 'focus' && isAway(m.app))),
    keepers: keepers.filter((k) => !quiet.has(k.id)),
    days: days.rows
  });
}
