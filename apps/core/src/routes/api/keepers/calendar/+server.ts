import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { json } from '@sveltejs/kit';
import { addDays, dueDay, dueFrom, dueStart, HOUR_MS, startOfDay } from '@uuli/contract';
import { memory, uuliHome } from '@uuli/memory';
import { addToCalendar, available, isSandboxed, isUnavailable } from '@uuli/platform';
import { isScratchCopy } from '#lib/server/homes.ts';
import { aheadIdOf, newChange, whenSaid } from '#lib/server/live/calendar.ts';
import {
  eventRefOf,
  linkEvent,
  moveEventTo,
  withCalendar
} from '#lib/server/truth/linked-event.ts';
import { listRow } from '#lib/server/truth/list.ts';
import { ics } from '#lib/server/watch/keepers.ts';

/** What the row says when Uuli cannot add it here, so a press never does nothing. */
const NOT_ADDED = {
  noTime: 'This has no time to add to Calendar.',
  copy: "This is a test copy of Uuli, so it can't open this computer's calendar.",
  closed: "Your calendar app didn't open. Open it, then try again."
} as const;

/**
 * Add a plan to the calendar, on the user's click. On a Mac it goes straight onto their calendar
 * through the same change a chat makes (`live/calendar.ts`): journaled, with Undo, never by
 * opening Calendar. Answers `{ ok, said, change }`, or `{ ok: false, why }`, never a quiet success.
 * On Windows Uuli writes an .ics and opens it, so the calendar app asks before saving.
 * docs/decisions/2026-12-08_uuli-changes-your-calendar-when-you-ask.md
 */
export async function POST({ request }) {
  const { id, fix } = (await request.json()) as { id?: string; fix?: 'event' };
  // Fix on an item whose calendar event disagrees: the event moves to when the item is due.
  if (fix === 'event') return fixEvent(id);
  // The item as it stands: a time the user moved is the one added.
  const k = id ? await listRow(id) : null;
  const due = k ? dueFrom(k.due, k.due_day) : null;
  if (!k || !due) return json({ ok: false, why: NOT_ADDED.noTime }, { status: 404 });
  if (process.platform === 'darwin') {
    const allDay = 'day' in due;
    const start = allDay ? startOfDay(dueDay(due)) : dueStart(due);
    const end = allDay ? startOfDay(addDays(dueDay(due), 1)) : new Date(start.getTime() + HOUR_MS);
    const event = { title: k.title, start: start.toISOString(), end: end.toISOString(), allDay };
    const now = new Date();
    const made = await newChange(
      {
        source: 'add_to_calendar',
        plan: { op: 'add', event },
        title: k.title,
        now: true,
        item: k.id
      },
      now
    );
    if ('why' in made) return json({ ok: false, why: made.why });
    // The item and the event it made stay linked: a later move of either one is seen.
    const after = made.change.after;
    const occurrence = after ? await aheadIdOf(after).catch(() => null) : null;
    if (occurrence) await linkEvent((await memory()).db, k.id, eventRefOf(occurrence));
    return json({
      ok: true,
      said: `On your calendar, ${whenSaid(event, now)}.`,
      change: made.change.id
    });
  }
  // A test or a scratch copy never opens the real calendar: its events are not this home's.
  if (isSandboxed() || isScratchCopy()) return json({ ok: false, why: NOT_ADDED.copy });
  const dir = join(uuliHome(), 'ics');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${k.id.replace(/[^\w-]/g, '_')}.ics`);
  writeFileSync(file, ics(k));
  const opened = await addToCalendar(file);
  if (isUnavailable(opened)) return json({ ok: false, why: opened.reason });
  if (!opened) return json({ ok: false, why: NOT_ADDED.closed });
  return json({ ok: true, said: 'Opened in your calendar app. Check it there and press OK.' });
}

/**
 * The Fix that changes the calendar: the item's linked event moves to when the item is due, with
 * Undo, only under the calendar switch's rules and never an event someone else organised.
 * docs/decisions/2026-12-08_your-list-says-what-state-each-thing-is-in.md
 */
async function fixEvent(id: string | undefined) {
  if (!available('calendar'))
    return json({ ok: false, why: 'To change an existing event, open it in your calendar app.' });
  const k = id ? await listRow(id) : null;
  const due = k ? dueFrom(k.due, k.due_day) : null;
  if (!k || !due) return json({ ok: false, why: NOT_ADDED.noTime }, { status: 404 });
  const [row] = await withCalendar([k]);
  const differs = row?.calendar_differs;
  if (!differs) return json({ ok: true, said: 'Your calendar already agrees.' });
  if (!differs.canMove)
    return json({
      ok: false,
      why: 'Uuli can move it once "Change your calendar when you ask" is on in Settings.'
    });
  const made = await moveEventTo(differs.event, due, { item: k.id });
  if ('why' in made) return json({ ok: false, why: made.why });
  return json({ ok: true, said: `${made.card}.`, change: made.change });
}
