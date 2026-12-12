import { error, json } from '@sveltejs/kit';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { calendarsSeen, setSeen } from '#lib/server/life/picks.ts';
import {
  calendarChangesOn,
  confirmChange,
  declineChange,
  undoChange
} from '#lib/server/live/calendar.ts';
import { calendarStore, WHY } from '#lib/server/live/calendar-store.ts';
import { calendarTitles } from '#lib/server/truth/now.ts';

/**
 * "Change your calendar when you ask", for Settings: the switch, whether the calendar is read, the
 * access macOS gives Uuli (never a prompt), and each calendar with who the person said sees it
 * (`seen`: null when never said, empty for only them), which the chat's AI is told.
 * docs/decisions/2026-12-08_uuli-changes-your-calendar-when-you-ask.md
 * docs/decisions/2026-12-09_an-event-is-checked-for-who-sees-its-calendar.md
 */
export async function GET() {
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  const store = calendarStore();
  return json({
    on: calendarChangesOn(access),
    calendar: (access?.deep?.calendar ?? access?.sources?.calendar) === true,
    reads: access?.liveReads === true,
    access: await store.access(),
    calendars: await calendarsNow(),
    ...(store.never ? { why: WHY[store.never] } : {})
  });
}

/**
 * Every calendar Uuli knows of: the ones the store can add to, the ones the calendar read names,
 * and the ones the person said who sees, each once by its title.
 */
async function calendarsNow(): Promise<{ title: string; seen: string[] | null }[]> {
  const listed = await calendarStore()
    .calendars()
    .catch(() => null);
  const read = await calendarTitles().catch(() => [] as string[]);
  const seen = await calendarsSeen();
  const titles = new Map<string, string>();
  for (const t of [
    ...(listed?.ok ? listed.calendars.filter((c) => c.writable).map((c) => c.title) : []),
    ...read,
    ...Object.values(seen).map((c) => c.title)
  ])
    if (!titles.has(t.trim().toLowerCase())) titles.set(t.trim().toLowerCase(), t.trim());
  return [...titles].map(([key, title]) => ({ title, seen: seen[key]?.groups ?? null }));
}

/**
 * { on }: the switch. { ask: true }: macOS's prompt for calendar access, on the user's click.
 * { yes: id }: a waiting change, made now. { no: id }: a waiting change, dropped. { undo: id }: a
 * change taken back, the event as it was. { seen: { calendar, groups } }: who sees a calendar,
 * from Settings (groups null forgets it).
 */
export async function POST({ request }) {
  const body = (await request.json()) as {
    on?: unknown;
    ask?: unknown;
    yes?: unknown;
    no?: unknown;
    undo?: unknown;
    seen?: { calendar?: unknown; groups?: unknown };
  };
  if (body.seen && typeof body.seen === 'object') {
    const g = body.seen.groups;
    const groups =
      g === null
        ? null
        : Array.isArray(g)
          ? g.filter((x): x is string => typeof x === 'string')
          : undefined;
    if (groups === undefined) error(400, 'seen.groups');
    if (typeof body.seen.calendar === 'string')
      return json({ ok: await setSeen(body.seen.calendar, groups) });
    error(400, 'seen.calendar');
  }
  if (typeof body.on === 'boolean') {
    await (await memory()).mergeSetting('access', { liveCalendar: body.on });
    return json({ ok: true });
  }
  if (body.ask === true) {
    const store = calendarStore();
    if (store.never) return json({ ok: false, why: WHY[store.never] });
    return json({ ok: true, access: await store.ask() });
  }
  if (typeof body.yes === 'string') return json(await confirmChange(body.yes));
  if (typeof body.no === 'string') return json({ ok: await declineChange(body.no) });
  if (typeof body.undo === 'string') return json(await undoChange(body.undo));
  error(400, 'on, ask, yes, no or undo');
}
