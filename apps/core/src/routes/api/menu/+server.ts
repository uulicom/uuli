import { dayOf, userDayBounds, userDayStart, type AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { unavailable } from '@uuli/platform';
import type { KeeperView } from '#lib/keepers/types.ts';
import { menuLines } from '#lib/keepers/views.ts';
import { sortingAlert, sortingStalled } from '#lib/server/ai/health.ts';
import { keepDiskInStep } from '#lib/server/full-disk.ts';
import { visibleName } from '#lib/server/organize/plan.ts';
import { orderEvents, orderList } from '#lib/server/order/index.ts';
import { collecting, watchState } from '#lib/server/watch/state.ts';
import { here } from '#lib/server/words.ts';
import { listReads, seesAll } from '#lib/keepers/reading.ts';

/**
 * Rows as a page receives them over JSON. PGlite gives a timestamptz back as a Date, whatever the
 * row's type says, and the views read the list as Home does with what it fetched.
 */
const asFetched = <T>(rows: unknown): T => JSON.parse(JSON.stringify(rows));

/**
 * The menu bar's lines (`menuLines`), from the one order Home reads. Each line passes
 * `visibleName` before the join, so a line break or direction mark in a title can never add or
 * reorder a line. Until `seesAll` holds, it never says nothing needs the user. No AI, no write.
 */
export async function GET() {
  const now = new Date();
  const { open, ordered } = await orderList(now);
  const { from, to } = userDayBounds(dayOf(userDayStart(now)));
  const events = await orderEvents(from, to, now);
  const access = await (await memory()).getSetting<AccessChoice>('access');
  const deep = access?.deep;
  const watch = await watchState();
  const stalled = sortingStalled(access, watch, now.getTime());
  const reads = listReads({
    switches: { messages: !!deep?.messages, calendar: !!deep?.calendar },
    collecting: collecting(watch, now),
    can: (id) => unavailable(id) === null,
    diskGranted: await keepDiskInStep()
  });
  const lines = menuLines(ordered, asFetched<KeeperView[]>(open), events, now, {
    seesAll: seesAll(reads, here),
    alert: stalled ? sortingAlert(stalled).menu : null
  });
  const body = new TextEncoder().encode(lines.map(visibleName).join('\n'));
  return new Response(body, {
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'content-length': String(body.byteLength)
    }
  });
}
