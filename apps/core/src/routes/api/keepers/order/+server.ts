import { json } from '@sveltejs/kit';
import { orderList } from '#lib/server/order/index.ts';
import { timeRead } from '#lib/server/timing.ts';
import { withCalendar } from '#lib/server/truth/linked-event.ts';

/**
 * Your list in order of what matters now, from one read: `open`, the open items, and
 * `ordered`, each item's place, group, mark and one-line why in the order every surface shows
 * them, when work comes back during time you protect, and what the read had to leave out. A clash
 * names the calendar event: this is the user's own screen, on the Mac. `calendar_differs` on an
 * item says when its linked event is somewhere else.
 */
export async function GET() {
  const r = await timeRead('order.list', () => orderList(new Date(), { eventTitles: true }));
  // Where an item's linked calendar event disagrees with it, the row says so with a Fix.
  return json({ ...r, open: await withCalendar(r.open) });
}
