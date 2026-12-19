// The open list in order of what matters now
// (docs/decisions/2026-11-25_your-list-ordered-by-why.md). Reads the list, picture and calendar
// once, each as the truth layer holds it, then `placeAll`. Cares are worked out on every read, so a Yes lifts its items at once.
import { DAY_MS, dueFrom } from '@uuli/contract';
import { memory } from '@uuli/memory';
import type { OrderEvent, OrderItem, OrderPart, Ordered } from '#lib/keepers/order-types.ts';
import { orderInputs, touches } from '../picture/effects.ts';
import { readPicture } from '../picture/index.ts';
import type { Picture } from '../picture/types.ts';
import { listRows, type KeeperNow } from '../truth/list.ts';
import type { Keeper } from '../watch/keepers.ts';
import { events } from '../truth/now.ts';
import { placeAll } from './rank.ts';

/** How far back the order looks for calendar events a timed plan could clash with, in days. */
const EVENTS_BEFORE_DAYS = 1;
/** How far ahead it looks, in days. */
const EVENTS_AHEAD_DAYS = 14;

/** The database gives a timestamptz back as a Date, whatever the row's type says. */
const iso = (at: string | Date) => new Date(at).toISOString();

/**
 * The calendar's occurrences from `from` up to `to`, as they stand in the truth layer (a time the
 * user told Uuli moves it; one they are not going to, or cancelled, is gone). An all-day event
 * has no minutes.
 */
export async function orderEvents(from: Date, to: Date, now = new Date()): Promise<OrderEvent[]> {
  return (await events(from, to, { now }))
    .filter((e) => e.on && e.going !== false && e.title)
    .map((e) => ({
      at: iso(e.at),
      minutes:
        e.allDay || !e.end ? null : Math.round((Date.parse(e.end) - Date.parse(e.at)) / 60_000),
      title: e.title!
    }));
}

/**
 * Settings' "Mark promises that are slipping", on unless turned off. Off, nothing is slipping: no
 * Slipping mark, no nudge, no overdue line in the menu bar.
 */
export async function slippingOn(): Promise<boolean> {
  return (await (await memory()).getSetting<{ on: boolean }>('slipping'))?.on ?? true;
}

export async function setSlipping(on: boolean): Promise<void> {
  await (await memory()).setSetting('slipping', { on });
}

/** What the order reads of one kept row, with the cares it touches in `picture`. */
function orderItem(k: Keeper, picture: Picture): OrderItem {
  return {
    id: k.id,
    kind: k.kind,
    status: k.status,
    who: k.who,
    title: k.title,
    detail: k.detail,
    committed: k.committed,
    reply: k.reply,
    history: k.history,
    waiting_on: k.waiting_on ?? null,
    ask_again: k.ask_again,
    found: iso(k.found),
    due: dueFrom(k.due, k.due_day),
    catchup: k.catchup,
    unsure: !!k.unsure,
    quiet_until: k.quiet_until === null ? null : iso(k.quiet_until),
    title_by: k.title_by,
    about: k.about ?? null,
    touches: touches(k, picture)
  };
}

/**
 * The open list, as the truth layer holds each item now (`truth/list.ts`), and its order. `who` and `eventTitles` (see `maySayClashTitle` in
 * `gate/calendar.ts`) are the reader's. A failed picture or calendar read is named in `partial`;
 * only a failed list or slipping read throws. Every reader gets every item, with its words.
 */
export async function orderList(
  now = new Date(),
  say: { who?: (name: string) => string; eventTitles?: boolean } = {}
): Promise<{ open: KeeperNow[]; ordered: Ordered }> {
  const [open, marksSlipping, picture, ahead] = await Promise.all([
    listRows({ status: 'open', unsure: true }, { now }),
    slippingOn(),
    readPicture().catch((e: unknown) => {
      console.error('uuli: the order could not read the picture', e);
      return null;
    }),
    orderEvents(
      new Date(now.getTime() - EVENTS_BEFORE_DAYS * DAY_MS),
      new Date(now.getTime() + EVENTS_AHEAD_DAYS * DAY_MS),
      now
    ).catch((e: unknown) => {
      console.error('uuli: the order could not read the calendar', e);
      return null;
    })
  ]);
  const seen = picture ?? { lines: [] };
  // A note can protect time without linking to a particular item. Check only the lines that
  // can touch an item in the per-row pass. The order still sees every protected window.
  const links = {
    lines: seen.lines.filter((l) =>
      l.effects.some((e) => e.kind === 'person' || e.kind === 'topic')
    )
  };
  const partial: OrderPart[] = [
    ...(picture ? [] : (['picture'] as const)),
    ...(ahead ? [] : (['events'] as const))
  ];
  const placed = placeAll({
    items: open.map((k) => orderItem(k, links)),
    inputs: orderInputs(seen),
    events: ahead ?? [],
    now,
    who: say.who ?? ((name) => name.split(/\s+/)[0]),
    eventTitles: say.eventTitles ?? false,
    marksSlipping
  });
  return { open, ordered: { ...placed, partial } };
}
