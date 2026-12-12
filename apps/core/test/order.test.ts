// The one order: where every open item goes, why, and what marks it. Each rule has its own row,
// with inputs in an order that would hide the rule if it were missing.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { DAY_START_HOUR, type Due, dueWords } from '@uuli/contract';
import {
  inWindow,
  type OrderCare,
  type Ordered,
  type OrderEvent,
  type OrderInputs,
  type OrderItem,
  type Placed,
  windowEnd
} from '../src/lib/keepers/order-types.ts';
import { placeAll, urgencyOf } from '../src/lib/server/order/rank.ts';
import { GUESS_MARK } from '../src/lib/server/picture/guess.ts';
import type { KeeperView } from '../src/lib/keepers/types.ts';
import {
  BACK_LINE,
  homeView,
  listView,
  MENU,
  menuLines as menuLinesOf,
  NOW_LINE,
  nowSentence,
  sayBack
} from '../src/lib/keepers/views.ts';

/** A local instant in November 2026. */
const on = (d: number, h: number, m = 0) => new Date(2026, 10, d, h, m);
const at = (d: number, h: number, m = 0) => on(d, h, m).toISOString();
const timed = (d: number, h: number, m = 0): Due => ({ at: at(d, h, m) });
// Wednesday 25 November 2026, 2:10 PM.
const NOW = on(25, 14, 10);

type Read = NonNullable<OrderItem['about']>;
const read = (over: Partial<Read> = {}): Read => ({
  deadline: null,
  by: 'ai',
  score: 80,
  ...over
});

/** An open ask from Lee, found this morning, undated, touching nothing. */
const item = (id: string, over: Partial<OrderItem> = {}): OrderItem => ({
  id,
  kind: 'ask',
  status: 'open',
  who: 'Lee',
  title: id,
  detail: null,
  committed: false,
  ask_again: false,
  found: at(25, 9),
  due: null,
  catchup: false,
  quiet_until: null,
  title_by: 'you',
  about: null,
  touches: [],
  ...over
});

/** A promise to Sam, in the user's own words. */
const promise = (id: string, over: Partial<OrderItem> = {}) =>
  item(id, { kind: 'promise', who: 'Sam', ...over });

const HALDEN: OrderCare = {
  id: 'work:topic:h',
  short: 'Halden launch',
  text: 'Halden launch',
  confirmed: true,
  through: false
};
const MARCO: OrderCare = {
  id: 'people:quick:m',
  short: 'Marco, daily',
  text: 'Marco, daily',
  confirmed: false,
  through: false
};
const FAMILY: OrderCare = {
  id: 'people:touch:leo',
  short: 'family comes first',
  text: 'family comes first',
  confirmed: true,
  through: true
};

const NONE: OrderInputs = { windows: [], boosts: [], cares: [] };
const withCares = (...cares: OrderCare[]): OrderInputs => ({ ...NONE, cares });
const holding = (...windows: ('evenings' | 'weekends')[]): OrderInputs => ({
  ...withCares(HALDEN, FAMILY),
  windows: windows.map((window) => ({ window, holds: true, from: `time:${window}` }))
});

const place = (
  items: OrderItem[],
  o: {
    inputs?: OrderInputs;
    events?: OrderEvent[];
    now?: Date;
    marksSlipping?: boolean;
    eventTitles?: boolean;
  } = {}
): Ordered =>
  placeAll({
    items,
    inputs: o.inputs ?? NONE,
    events: o.events ?? [],
    now: o.now ?? NOW,
    who: (name) => name,
    eventTitles: o.eventTitles ?? true,
    marksSlipping: o.marksSlipping ?? true
  });
const byId = (o: Ordered): Record<string, Placed> =>
  Object.fromEntries(o.items.map((p) => [p.id, p]));
const one = (k: OrderItem, o?: Parameters<typeof place>[1]) => place([k], o).items[0];

/** Work that matters and is not urgent: due Friday, high stakes, on a confirmed care. */
const work = (id: string, over: Partial<OrderItem> = {}) =>
  item(id, {
    due: timed(27, 10),
    about: read({ stakes: 'high' }),
    touches: [HALDEN.id],
    ...over
  });

test('an ask due in two hours that touches nothing you care about takes a place in Now', () => {
  const p = one(item('soon', { due: timed(25, 16, 10) }));
  assert.equal(p.place, 'now');
  assert.ok(p.score < 45, `it scores ${p.score}, so its weight alone would not place it there`);
});

test('asks from the catch-up, week-old asks, scams and dates waiting on Still on never take Now, so a live ask gets its place', () => {
  const pressing = { due: timed(24, 9), about: read({ stakes: 'high' as const }) };
  const by = byId(
    place([
      item('catchup', { ...pressing, catchup: true }),
      item('weekold', { ...pressing, found: at(15, 9) }),
      item('scam', { ...pressing, kind: 'scam' }),
      item('still-on', { ...pressing, kind: 'plan', ask_again: true }),
      item('live', { due: timed(24, 9) })
    ])
  );
  assert.equal(by.live.place, 'now');
  for (const id of ['catchup', 'weekold', 'scam', 'still-on'])
    assert.equal(by[id].place, 'apart', id);
});

test('a promise from the catch-up sits apart even when taken on', () => {
  const p = one(promise('old', { catchup: true, committed: true, due: timed(24, 9) }));
  assert.equal(p.place, 'apart');
  assert.equal(p.section, 'catchup');
  assert.equal(p.mark, null, 'a catch-up item gets no mark');
  assert.equal(p.nudge, false);
});

test('every item has one section of Your list, by who is waiting on whom', () => {
  const by = byId(
    place([
      item('scam', { kind: 'scam' }),
      item('catchup-ask', { catchup: true }),
      promise('catchup-promise', { catchup: true, committed: true }),
      item('plan', { kind: 'plan' }),
      item('older', { found: at(17, 14, 9) }),
      item('waiting', { found: at(18, 14, 11) }),
      item('taken', { committed: true }),
      promise('promise'),
      item('remember', { kind: 'remember' })
    ])
  );
  assert.deepEqual(Object.fromEntries(Object.values(by).map((p) => [p.id, p.section])), {
    scam: 'scam',
    'catchup-ask': 'catchup',
    'catchup-promise': 'catchup',
    plan: 'dates',
    older: 'older',
    waiting: 'waiting',
    taken: 'on-it',
    promise: 'on-it',
    remember: 'on-it'
  });
});

test("a placed item names the cares it touches, by their short words, for the card's Touches line", () => {
  const p = one(item('deck', { touches: [HALDEN.id, 'work:topic:gone'] }), {
    inputs: withCares(HALDEN, MARCO)
  });
  assert.deepEqual(p.touches, [{ id: HALDEN.id, label: 'Halden launch' }]);
});

test('an evenings guess Uuli is sure of holds nothing back', () => {
  const evening = on(25, 19);
  const inputs: OrderInputs = {
    ...withCares(HALDEN),
    windows: [{ window: 'evenings', holds: false, from: 'time:evenings' }]
  };
  const o = place([work('deck')], { inputs, now: evening });
  assert.equal(o.items[0].held, null);
  assert.equal(o.items[0].place, 'now');
  assert.equal(o.protected, null);
});

test('under a confirmed evenings hold, overdue work keeps a place in Now or Today', () => {
  const p = one(work('late', { due: timed(24, 9) }), {
    inputs: holding('evenings'),
    now: on(25, 19)
  });
  assert.ok(p.place === 'now' || p.place === 'today', p.place);
  assert.equal(p.held, null);
});

test('under a confirmed hold, work due today keeps a place in Now or Today', () => {
  const p = one(work('tonight', { due: timed(25, 21) }), {
    inputs: holding('evenings'),
    now: on(25, 19)
  });
  assert.ok(p.place === 'now' || p.place === 'today', p.place);
  assert.equal(p.held, null);
});

test('a confirmed hold sends work that is not urgent to Can wait, saying when it comes back', () => {
  const o = place([work('deck')], { inputs: holding('evenings'), now: on(25, 19) });
  assert.equal(o.items[0].place, 'wait');
  assert.equal(o.items[0].held, 'protected');
  assert.equal(o.items[0].back, at(26, 9));
  assert.equal(o.protected, at(26, 9));
});

test('people and dates show through protected time', () => {
  const by = byId(
    place(
      [
        work('recital-ask', { touches: [FAMILY.id] }),
        item('dinner', { kind: 'plan', due: timed(27, 19), about: read({ stakes: 'high' }) })
      ],
      { inputs: holding('evenings'), now: on(25, 19) }
    )
  );
  assert.equal(by['recital-ask'].held, null);
  assert.notEqual(by['recital-ask'].place, 'wait');
  assert.equal(by.dinner.held, null);
});

test('a confirmed weekends hold from Friday evening brings work back on Monday at 9', () => {
  const friday = on(27, 19);
  const p = one(work('deck', { due: timed(30, 15) }), {
    inputs: holding('evenings', 'weekends'),
    now: friday
  });
  assert.equal(p.back, at(30, 9));
  // Evenings alone end on Saturday morning.
  const evenings = one(work('deck', { due: timed(30, 15) }), {
    inputs: holding('evenings'),
    now: friday
  });
  assert.equal(evenings.back, at(28, 9));
});

test('a hold after midnight says work comes back at 9 that morning', () => {
  const p = one(work('deck'), { inputs: holding('evenings'), now: on(26, 1) });
  assert.equal(p.held, 'protected');
  assert.equal(p.back, at(26, 9));
});

test('evenings are weekday evenings from 5:30 PM to 6 AM, and weekends are the user days Saturday and Sunday', () => {
  const evenings: [Date, boolean][] = [
    [on(25, 17, 29), false],
    [on(25, 17, 30), true],
    [on(26, 5, 59), true],
    [on(26, 6), false],
    [on(27, 23), true],
    // Friday's evening runs into Saturday morning; Sunday's is the weekend's.
    [on(28, 1), true],
    [on(29, 20), false],
    [on(30, 1), false]
  ];
  for (const [when, covered] of evenings)
    assert.equal(inWindow('evenings', when), covered, `evenings at ${when.toString()}`);
  // The user's day turns at DAY_START_HOUR, so the small hours of Saturday are Friday's and those
  // of Monday are Sunday's.
  const weekends: [Date, boolean][] = [
    [on(28, 0), false],
    [on(28, DAY_START_HOUR - 1, 59), false],
    [on(28, DAY_START_HOUR), true],
    [on(29, 23, 59), true],
    [on(30, 0), true],
    [on(30, DAY_START_HOUR - 1, 59), true],
    [on(30, DAY_START_HOUR), false]
  ];
  for (const [when, covered] of weekends)
    assert.equal(inWindow('weekends', when), covered, `weekends at ${when.toString()}`);
  // A stretch ends where its cover ends: at the start of Monday's user day.
  for (const when of [on(28, DAY_START_HOUR), on(30, 1)])
    assert.equal(windowEnd('weekends', when).getTime(), on(30, DAY_START_HOUR).getTime());
});

test("at 1 AM on Monday the weekend still holds work, and from Monday's 4 AM it does not", () => {
  const sunday = one(work('deck', { due: null }), {
    inputs: holding('weekends'),
    now: on(30, 1)
  });
  assert.equal(inWindow('weekends', on(30, 1)), true);
  assert.equal(sunday.held, 'protected');
  assert.equal(sunday.back, at(30, 9));
  assert.equal(inWindow('weekends', on(30, DAY_START_HOUR)), false);
});

test("at 1 AM on Saturday it is Friday's evening, not yet the weekend", () => {
  const saturday = on(28, 1);
  assert.equal(inWindow('evenings', saturday), true);
  assert.equal(inWindow('weekends', saturday), false);
  const evenings = one(work('deck', { due: null }), { inputs: holding('evenings'), now: saturday });
  assert.equal(evenings.held, 'protected');
  assert.equal(evenings.back, at(28, 9));
});

test('a Monday evening hold still holds at 7 AM on Tuesday and lets go at 9, as its why line said', () => {
  const deck = work('deck');
  const monday = one(deck, { inputs: holding('evenings'), now: on(23, 19) });
  assert.equal(monday.back, at(24, 9));
  const early = place([deck], { inputs: holding('evenings'), now: on(24, 7) });
  assert.equal(early.items[0].place, 'wait');
  assert.equal(early.items[0].held, 'protected');
  assert.equal(early.items[0].back, at(24, 9));
  assert.equal(early.protected, at(24, 9));
  const nine = place([deck], { inputs: holding('evenings'), now: on(24, 9) });
  assert.equal(nine.items[0].held, null);
  assert.equal(nine.items[0].back, null);
  assert.equal(nine.items[0].place, 'now');
  assert.equal(nine.protected, null);
});

test('a held item is placed as usual at the very instant its back says, evenings and weekends alike', () => {
  const cases: [string, OrderInputs, Date][] = [
    ['evenings', holding('evenings'), on(25, 19)],
    ['weekends', holding('weekends'), on(29, 15)]
  ];
  for (const [name, inputs, now] of cases) {
    const deck = work('deck', { due: null });
    const held = one(deck, { inputs, now });
    assert.equal(held.held, 'protected', name);
    assert.ok(held.back, name);
    const back = new Date(held.back);
    const before = one(deck, { inputs, now: new Date(back.getTime() - 1) });
    assert.equal(before.held, 'protected', `${name}: held until its back`);
    assert.equal(before.back, held.back, `${name}: the same back all through the hold`);
    assert.equal(one(deck, { inputs, now: back }).held, null, `${name}: released at its back`);
  }
});

test('a hold window whose stretch never ends throws, rather than hanging every read of the list', async (t) => {
  const windows = await import('../src/lib/keepers/order-types.ts');
  // A window end that does not move past the instant it was asked about: the order must refuse
  // it at once. A fresh copy of the order loads it, so the other rows keep the real windows.
  t.mock.module('#lib/keepers/order-types.ts', {
    exports: { ...windows, windowEnd: (_w: string, from: Date) => from }
  });
  const fresh = '../src/lib/server/order/rank.ts?stuck-window';
  // The query only makes Node load the module again; its exports are rank.ts's.
  const stuck = (await import(fresh)) as typeof import('../src/lib/server/order/rank.ts');
  assert.throws(
    () =>
      stuck.placeAll({
        items: [work('deck')],
        inputs: holding('evenings'),
        events: [],
        now: on(25, 19),
        who: (name) => name,
        eventTitles: true,
        marksSlipping: true
      }),
    /the evenings window covering .* does not end after it/
  );
});

test('Ask me tomorrow puts an overdue promise under Can wait until the time picked, says it is held, then it is placed as usual', () => {
  const asked = promise('deck', { due: timed(24, 9), quiet_until: at(26, 9) });
  const held = one(asked);
  assert.equal(held.place, 'wait');
  assert.equal(held.held, 'asked-tomorrow');
  assert.equal(held.back, asked.quiet_until);
  assert.equal(held.nudge, false);
  const after = one(asked, { now: on(26, 9) });
  assert.equal(after.place, 'now');
  assert.equal(after.held, null);
  assert.equal(after.back, null);
  assert.equal(after.mark, 'slipping');
});

test('Ask me tomorrow places an item under Can wait until its time, overdue or not', () => {
  const late = (id: string, over: Partial<OrderItem> = {}) =>
    item(id, { due: timed(24, 9), ...over });
  // The asked item scores highest, so without its rest it would lead Now and push `d` out.
  const asked = late('asked', { about: read({ stakes: 'high' }), quiet_until: at(26, 9) });
  const by = byId(place([asked, late('b'), late('c'), late('d')]));
  assert.equal(by.asked.place, 'wait');
  assert.deepEqual(
    ['b', 'c', 'd'].map((id) => by[id].place),
    ['now', 'now', 'now'],
    'the next item takes its place in Now'
  );
  // Its time passed: back in Now.
  assert.equal(one(late('asked', { quiet_until: at(25, 13, 10) })).place, 'now');
  // With no date it waits too.
  assert.equal(one(late('asked', { due: null, quiet_until: at(26, 9) })).place, 'wait');
});

test('a promise overdue more than 14 days keeps its overdue group with no slipping mark', () => {
  // Counted from the end of its due: a day's due ends at 4 AM the next morning.
  const by = byId(
    place([
      promise('past-reach', { due: { day: '2026-11-10' } }),
      promise('in-reach', { due: { day: '2026-11-11' } })
    ])
  );
  assert.equal(by['past-reach'].group, 'overdue');
  assert.equal(by['past-reach'].mark, null);
  assert.equal(by['past-reach'].nudge, false);
  assert.equal(by['in-reach'].mark, 'slipping');
});

test('a promise to a named person overdue within 14 days is marked slipping and offers the nudge', () => {
  const by = byId(
    place([
      promise('sam', { due: timed(24, 9) }),
      promise('nobody', { who: null, due: timed(24, 9) }),
      item('not-taken', { due: timed(24, 9) }),
      item('taken', { committed: true, due: timed(24, 9) })
    ])
  );
  assert.equal(by.sam.mark, 'slipping');
  assert.equal(by.sam.nudge, true);
  assert.equal(by.nobody.nudge, false, 'a promise to no one in particular does not slip');
  assert.equal(by['not-taken'].nudge, false, 'an ask not taken on is not the user’s to keep');
  assert.equal(by.taken.mark, 'slipping');
});

test('with Mark promises that are slipping off, nothing is marked slipping or offers the nudge, and on brings the mark back', () => {
  const items = [
    promise('late', { due: timed(24, 9) }),
    item('taken', { committed: true, due: timed(24, 9) }),
    promise('soon', { due: timed(25, 17) })
  ];
  const off = byId(place(items, { marksSlipping: false }));
  for (const id of ['late', 'taken', 'soon']) {
    assert.notEqual(off[id].mark, 'slipping', `${id} wears no Slipping mark`);
    assert.equal(off[id].nudge, false, `${id} offers no New date or Ask me tomorrow`);
  }
  assert.equal(off.late.group, 'overdue', 'its date still says overdue');
  assert.equal(off.soon.mark, 'due-soon', 'Due soon is not the slipping mark');
  const on = byId(place(items, { marksSlipping: true }));
  assert.equal(on.late.mark, 'slipping');
  assert.equal(on.late.nudge, true);
  assert.equal(on.taken.mark, 'slipping');
  assert.equal(on.soon.nudge, true);
});

test("a promise in someone else's words is never marked slipping", () => {
  const by = byId(
    place([
      promise('theirs', { title_by: 'them', due: timed(24, 9) }),
      promise('ai', { title_by: 'ai', due: timed(24, 9) })
    ])
  );
  assert.equal(by.theirs.mark, null);
  assert.equal(by.theirs.nudge, false);
  assert.equal(by.ai.mark, 'slipping', 'a title the AI wrote still counts');
});

test('an overdue item wears one mark, Slipping, and its date says overdue', () => {
  const p = one(promise('halden-deck', { due: timed(25, 9) }));
  assert.equal(p.mark, 'slipping');
  assert.equal(p.group, 'overdue');
});

test('an undated promise is never slipping and offers no nudge, however long ago it was taken on', () => {
  const p = one(promise('someday', { committed: true, found: at(15, 9) }));
  assert.equal(p.mark, null);
  assert.equal(p.nudge, false);
  assert.equal(p.group, 'none');
});

test('what you took on and dates due within a day wear Due soon, counted to the start of the due', () => {
  const by = byId(
    place([
      promise('soon', { due: timed(25, 17) }),
      item('ask', { due: timed(25, 17) }),
      item('date', { kind: 'plan', due: timed(26, 10) }),
      item('date-later', { kind: 'plan', due: timed(26, 20) }),
      // An all-day due tomorrow starts at 4 AM on Thursday, under a day away; Friday's starts at
      // 4 AM on Friday, more than a day away.
      promise('tomorrow', { due: { day: '2026-11-26' } }),
      promise('friday', { due: { day: '2026-11-27' } }),
      // Today's started at 4 AM this morning and has not ended.
      promise('today', { due: { day: '2026-11-25' } }),
      // Yesterday's ended at 4 AM this morning.
      promise('ended', { due: { day: '2026-11-24' } }),
      promise('theirs-late', { title_by: 'them', due: timed(24, 9) })
    ])
  );
  assert.equal(by.soon.mark, 'due-soon');
  assert.equal(by.soon.nudge, true, 'the nudge comes a day early');
  assert.equal(by.ask.mark, null, 'an ask not taken on is not yours yet');
  assert.equal(by.date.mark, 'due-soon');
  assert.equal(by['date-later'].mark, null);
  assert.equal(by.tomorrow.mark, 'due-soon', 'from the start of the day before an all-day due');
  assert.equal(by.friday.mark, null);
  assert.equal(by.today.mark, 'due-soon', 'started, not ended');
  assert.notEqual(by.ended.mark, 'due-soon', 'ended is overdue, never due soon');
  assert.equal(by['theirs-late'].mark, null, 'overdue is never due soon');
});

test('an all-day due wears Due soon within a day of its midnight start, and a timed due within a day of its time', () => {
  const tomorrow = promise('tomorrow', { due: { day: '2026-11-26' } });
  // 11 PM on the 24th: the due starts 25 hours later.
  assert.equal(one(tomorrow, { now: on(24, 23) }).mark, null);
  // 3 AM on the 25th, the night before it: it starts 21 hours later.
  assert.equal(one(tomorrow, { now: on(25, 3) }).mark, 'due-soon');
  assert.equal(one(tomorrow, { now: on(26, 1) }).mark, 'due-soon');
  const timedTomorrow = promise('timed', { due: timed(26, 14) });
  assert.equal(one(timedTomorrow, { now: on(25, 13) }).mark, null, '25 hours ahead');
  assert.equal(one(timedTomorrow, { now: on(25, 14) }).mark, 'due-soon');
});

test('up late on Thursday, a promise due Friday is due tomorrow and needs you, never Can wait', () => {
  // 3:40 AM on Thursday 26 November: Friday is tomorrow by the calendar, 20 hours off.
  const friday = promise('friday', { due: { day: '2026-11-27' } });
  const p = one(friday, { now: on(26, 3, 40) });
  assert.equal(p.group, 'tomorrow');
  assert.equal(p.mark, 'due-soon');
  assert.notEqual(p.place, 'wait');
});

test('a timed date that overlaps a calendar event says what it clashes with', () => {
  const dinner = item('dinner', { kind: 'plan', title: 'Dinner', due: timed(26, 18) });
  const events: OrderEvent[] = [
    { at: at(26, 0), minutes: null, title: 'Holiday' },
    { at: at(26, 18), minutes: 90, title: 'Dinner' },
    { at: at(26, 17), minutes: 60, title: 'Gym' },
    { at: at(26, 18, 30), minutes: 60, title: 'Board call' }
  ];
  const p = one(dinner, { events });
  assert.deepEqual(p.clash, { title: 'Board call', at: at(26, 18, 30) });
  assert.match(p.why, /^clashes with Board call at 6:30 PM · /);
  assert.match(
    one(dinner, { events, eventTitles: false }).why,
    /^clashes with a calendar event at 6:30 PM · /,
    'a reader that may not carry calendar titles hears only the time'
  );
  assert.equal(
    one(dinner, { events: events.slice(0, 3) }).clash,
    null,
    'an all-day event, its own entry and one that ends as it starts are no clash'
  );
});

test("the why line keeps the cares' whole words beside the cut", () => {
  const text = 'Keeping the Halden launch on track for the reviews';
  assert.equal(text.length, 50);
  const care: OrderCare = { ...HALDEN, text, short: `${text.slice(0, 39)}…` };
  const p = one(item('deck', { who: null, touches: [care.id] }), { inputs: withCares(care) });
  assert.match(p.why, /…$/);
  assert.equal(p.whyWhole, text);
});

test('the why line is made only of who, a yes already given, what matters, when and how long, with times said as 5 PM', () => {
  const deck = item('deck', {
    who: 'Marco',
    committed: true,
    due: timed(25, 17),
    about: read({ stakes: 'high', minutes: 20, deadline: { firm: true, why: 'review at 5' } }),
    touches: [MARCO.id, HALDEN.id]
  });
  const p = one(deck, { inputs: withCares(MARCO, HALDEN) });
  // An ask the user already said yes to needs doing, not a reply.
  assert.equal(p.why, 'Marco · you said yes · Halden launch · due 5 PM, firm · about 20 minutes');
});

test("a care the user has not confirmed is said as Uuli's guess", () => {
  const p = one(item('reply', { who: 'Marco', touches: [MARCO.id] }), {
    inputs: withCares(MARCO)
  });
  assert.equal(p.why, `Marco · Marco, daily ${GUESS_MARK}`);
  assert.equal(p.whyWhole, `Marco · Marco, daily ${GUESS_MARK}`);
});

test('a lesson raises an item by its person or a care, never past the cap', () => {
  // Due tomorrow, high stakes, no care: 0.3 x 1 x 0.6 scores 18.
  const base = { due: timed(26, 12), about: read({ stakes: 'high' }) };
  const inputs: OrderInputs = {
    ...NONE,
    boosts: [
      { who: 'Marco', boost: 0.5 },
      { care: HALDEN.id, boost: 0.5 },
      { who: 'Ana', boost: 0.5 }
    ]
  };
  const by = byId(
    place(
      [
        item('plain', base),
        item('person', { ...base, who: 'Marco' }),
        item('care', { ...base, touches: [HALDEN.id] }),
        item('both', { ...base, who: 'Marco', touches: [HALDEN.id] })
      ],
      { inputs }
    )
  );
  assert.equal(by.plain.score, 18);
  assert.equal(by.person.score, 27);
  assert.equal(by.care.score, 27);
  assert.equal(by.both.score, 29, 'two boosts of 0.5 lift by 0.6 at most');
});

test('how much you care, what is at stake and whether you took it on each weigh in the score', () => {
  const base = { due: timed(26, 12) };
  const by = byId(
    place(
      [
        item('none', base),
        item('low', { ...base, about: read({ stakes: 'low' }) }),
        item('high', { ...base, about: read({ stakes: 'high' }) }),
        item('taken', { ...base, committed: true }),
        item('sure', { ...base, touches: [MARCO.id] }),
        item('confirmed', { ...base, touches: [HALDEN.id] })
      ],
      { inputs: withCares(MARCO, HALDEN) }
    )
  );
  // 0.3 for no care, 0.6 for unknown stakes, 0.6 for tomorrow.
  assert.equal(by.none.score, 11);
  assert.equal(by.low.score, 7);
  assert.equal(by.high.score, 18);
  assert.equal(by.taken.score, 12);
  assert.equal(by.sure.score, 31);
  assert.equal(by.confirmed.score, 36);
});

test('how soon and how firm, in the score and in words', () => {
  const u = (due: Due | null, firm?: boolean) => urgencyOf(due, firm, NOW);
  assert.deepEqual(u(null), { group: 'none', u: 0.35, say: '' });
  assert.deepEqual(u(timed(25, 9)), { group: 'overdue', u: 1, say: 'overdue' });
  assert.deepEqual(u(timed(25, 18)), { group: 'today', u: 1, say: 'due 6 PM' });
  assert.deepEqual(u(timed(25, 18), true), { group: 'today', u: 1, say: 'due 6 PM, firm' });
  assert.deepEqual(u(timed(25, 18), false), { group: 'today', u: 0.85, say: 'due 6 PM' });
  assert.deepEqual(u(timed(25, 20)), { group: 'today', u: 0.85, say: 'due 8 PM' });
  assert.deepEqual(u({ day: '2026-11-25' }), { group: 'today', u: 0.85, say: 'due today' });
  assert.deepEqual(u(timed(26, 10)), { group: 'tomorrow', u: 0.6, say: 'due tomorrow' });
  assert.deepEqual(u(timed(27, 10)), { group: 'week', u: 0.45, say: 'due Fri, 10 AM' });
  assert.deepEqual(u(timed(3 + 30, 10)), { group: 'later', u: 0.3, say: '' });
});

test('an all-day item due today is due today, not overdue', () => {
  const today = item('today', { due: { day: '2026-11-25' } });
  for (const now of [NOW, on(25, 23, 59)]) {
    const p = one(today, { now });
    assert.equal(p.group, 'today', now.toString());
    assert.equal(p.urgent, true);
  }
  assert.equal(one(today, { now: on(26, 0) }).group, 'overdue', 'the day ends at midnight');
});

test('one promise at one clock reads the same in its group, its words and its why, counted in calendar days, and its mark to the start of its due', () => {
  // Thursday 26 November 2026. "Tonight" said on Wednesday is due all of Wednesday, so its day
  // ends at midnight; a time at 1 AM on Thursday falls on Thursday. The group is what Your list,
  // the cards and my_list read; the mark is Home's, Due soon from a day before the due's start
  // (midnight for an all-day due); nudge is the slipping rule, counted 24 hours ahead and 14 days
  // back from the end.
  const tonightWed: Due = { day: '2026-11-25' };
  const allDayThu: Due = { day: '2026-11-26' };
  const nineThu = timed(26, 9);
  const oneThu = timed(26, 1);
  type Reads = Pick<Placed, 'group' | 'mark' | 'nudge'> & { words: string; say: string };
  const rows: [string, Due, Date, Reads][] = [
    [
      'tonight on Wednesday, before midnight',
      tonightWed,
      on(25, 23, 20),
      { group: 'today', words: 'Today', say: 'due today', mark: 'due-soon', nudge: true }
    ],
    ...[on(26, 0, 13), on(26, 3, 59), on(26, 4, 1)].map((now): [string, Due, Date, Reads] => [
      'tonight on Wednesday, after midnight',
      tonightWed,
      now,
      { group: 'overdue', words: 'Yesterday', say: 'overdue', mark: 'slipping', nudge: true }
    ]),
    [
      'all day Thursday, on Wednesday night',
      allDayThu,
      on(25, 23, 20),
      { group: 'tomorrow', words: 'Tomorrow', say: 'due tomorrow', mark: 'due-soon', nudge: false }
    ],
    ...[on(26, 0, 13), on(26, 3, 59), on(26, 10)].map((now): [string, Due, Date, Reads] => [
      'all day Thursday, from midnight on Thursday',
      allDayThu,
      now,
      { group: 'today', words: 'Today', say: 'due today', mark: 'due-soon', nudge: true }
    ]),
    [
      'all day Thursday, 14 days after its end less a minute',
      allDayThu,
      on(40, 23, 59),
      { group: 'overdue', words: '26 Nov', say: 'overdue', mark: 'slipping', nudge: true }
    ],
    [
      'all day Thursday, 14 days after its end and a minute',
      allDayThu,
      on(41, 0, 1),
      { group: 'overdue', words: '26 Nov', say: 'overdue', mark: null, nudge: false }
    ],
    [
      '9 AM Thursday, read at 11:20 PM on Wednesday',
      nineThu,
      on(25, 23, 20),
      {
        group: 'tomorrow',
        words: 'Tomorrow, 9 AM',
        say: 'due tomorrow',
        mark: 'due-soon',
        nudge: true
      }
    ],
    ...[on(26, 0, 13), on(26, 8, 59)].map((now): [string, Due, Date, Reads] => [
      '9 AM Thursday, read on Thursday before it',
      nineThu,
      now,
      { group: 'today', words: 'Today, 9 AM', say: 'due 9 AM', mark: 'due-soon', nudge: true }
    ]),
    ...[on(26, 9), on(26, 9, 1)].map((now): [string, Due, Date, Reads] => [
      '9 AM Thursday, from the minute itself',
      nineThu,
      now,
      { group: 'overdue', words: 'Today, 9 AM', say: 'overdue', mark: 'slipping', nudge: true }
    ]),
    [
      '1 AM Thursday, read at 11:20 PM on Wednesday',
      oneThu,
      on(25, 23, 20),
      {
        group: 'tomorrow',
        words: 'Tomorrow, 1 AM',
        say: 'due tomorrow',
        mark: 'due-soon',
        nudge: true
      }
    ],
    [
      '1 AM Thursday, from the minute itself',
      oneThu,
      on(26, 1),
      { group: 'overdue', words: 'Today, 1 AM', say: 'overdue', mark: 'slipping', nudge: true }
    ]
  ];
  // Every row in one comparison, so a reader that drifts shows each clock it gets wrong.
  const at = (name: string, now: Date) => `${name}, at ${now.toString()}`;
  assert.deepEqual(
    rows.map(([name, due, now]) => {
      const p = one(promise(name, { due }), { now });
      return {
        at: at(name, now),
        group: p.group,
        words: dueWords(due, now),
        say: urgencyOf(due, undefined, now).say,
        mark: p.mark,
        nudge: p.nudge
      };
    }),
    rows.map(([name, , now, reads]) => ({ at: at(name, now), ...reads }))
  );
});

test('kept quiet only when the AI read it as low stakes, sure, and touching nothing you care about', () => {
  const newsletter = (id: string, over: Partial<OrderItem> = {}) =>
    item(id, { about: read({ stakes: 'low', score: 90 }), ...over });
  const by = byId(
    place(
      [
        newsletter('quiet'),
        newsletter('rules', { about: read({ stakes: 'low', score: 90, by: 'rules' }) }),
        newsletter('unsure', { about: read({ stakes: 'low', score: 80 }) }),
        newsletter('taken', { committed: true }),
        newsletter('cared', { touches: [HALDEN.id] }),
        newsletter('urgent', { due: timed(25, 20) }),
        newsletter('date', { kind: 'plan' })
      ],
      { inputs: withCares(HALDEN) }
    )
  );
  assert.equal(by.quiet.place, 'quiet');
  for (const id of ['rules', 'unsure', 'taken', 'cared', 'urgent'])
    assert.notEqual(by[id].place, 'quiet', id);
  assert.equal(by.date.place, 'apart', 'a date kept quiet is set apart');
});

test('a date that would only wait is set apart', () => {
  const by = byId(place([item('date', { kind: 'plan' }), item('ask')]));
  assert.equal(by.date.place, 'apart');
  assert.equal(
    by.ask.place,
    'now',
    'an ask waiting on the user is never set apart or left to wait'
  );
});

test('Now holds at most three, the strongest first, and the rest go to Today', () => {
  const late = (id: string, stakes: Read['stakes']) =>
    item(id, { due: timed(24, 9), about: read({ stakes }) });
  const o = place([
    late('low', 'low'),
    late('mid', 'medium'),
    late('none', undefined),
    late('high', 'high')
  ]);
  assert.deepEqual(
    o.items.map((p) => [p.id, p.place]),
    [
      ['high', 'now'],
      ['mid', 'now'],
      ['none', 'now'],
      ['low', 'today']
    ]
  );
});

/** Your list's view of an open item, which Home joins to the order by id. */
const viewOf = (k: OrderItem): KeeperView => ({
  id: k.id,
  kind: k.kind,
  title: k.title,
  detail: k.detail,
  who: k.who,
  app: null,
  due: k.due && 'at' in k.due ? k.due.at : null,
  due_day: k.due && 'day' in k.due ? k.due.day : null,
  due_text: null,
  status: 'open',
  confidence: 'heard',
  history: [],
  found: k.found,
  ask_again: k.ask_again,
  sorter: 'rules',
  committed: k.committed,
  reply: null,
  reply_at: null
});

test('an ask waiting on you and a promise due soon never sit under Can wait, so Home never says nothing needs you', () => {
  const dentist = item('dentist', { due: { day: '2026-11-27' } });
  const milk = promise('milk', { due: timed(26, 9) });
  const o = place([dentist, milk]);
  const by = byId(o);
  assert.ok(by.dentist.score < 20 && by.milk.score < 20, 'both weigh too little for Today');
  assert.equal(by.dentist.section, 'waiting');
  assert.equal(by.dentist.place, 'now');
  assert.equal(by.milk.mark, 'due-soon');
  assert.equal(by.milk.place, 'now');
  const home = homeView(o, [dentist, milk].map(viewOf));
  assert.equal(home.line.count, 2);
  assert.notEqual(nowSentence(home.line, NOW), NOW_LINE.nothing);
});

test('Now holds three asks waiting on you, the strongest first, and the next takes Today', () => {
  const o = place([
    item('later', { due: { day: '2026-11-29' } }),
    item('undated'),
    item('sooner', { due: { day: '2026-11-27' } }),
    item('middle', { due: { day: '2026-11-28' } })
  ]);
  assert.deepEqual(
    o.items.map((p) => [p.id, p.place]),
    [
      ['sooner', 'now'],
      ['middle', 'now'],
      ['later', 'now'],
      ['undated', 'today']
    ]
  );
});

test('Ask me tomorrow, protected time and Kept quiet still win over an ask waiting on you or a Due soon, and a full Now sends the ask to Today', () => {
  const dentist = (over: Partial<OrderItem> = {}) =>
    item('dentist', { due: { day: '2026-11-27' }, ...over });
  const milk = (over: Partial<OrderItem> = {}) => promise('milk', { due: timed(26, 9), ...over });

  const snoozed = one(dentist({ quiet_until: at(26, 9) }));
  assert.deepEqual([snoozed.place, snoozed.held], ['wait', 'asked-tomorrow']);

  const evening = on(25, 19);
  const held = byId(place([dentist(), milk()], { inputs: holding('evenings'), now: evening }));
  assert.equal(held.milk.mark, 'due-soon');
  for (const id of ['dentist', 'milk'])
    assert.deepEqual([held[id].place, held[id].held], ['wait', 'protected'], id);

  // Thursday 9:30 AM: the evening hold has let go, and a promise due Friday at 8 is due soon.
  const after = one(milk({ due: timed(27, 8) }), {
    inputs: holding('evenings'),
    now: on(26, 9, 30)
  });
  assert.deepEqual([after.place, after.held, after.mark], ['now', null, 'due-soon']);

  const quiet = one(dentist({ about: read({ stakes: 'low', score: 90 }) }));
  assert.equal(quiet.place, 'quiet');

  const full = byId(
    place([work('a'), work('b'), work('c'), dentist()], { inputs: withCares(HALDEN) })
  );
  assert.deepEqual(
    ['a', 'b', 'c', 'dentist'].map((id) => full[id].place),
    ['now', 'now', 'now', 'today']
  );

  const plan = one(item('dinner', { kind: 'plan', due: timed(26, 9) }));
  assert.deepEqual([plan.place, plan.mark], ['apart', 'due-soon'], 'a date is not work');
});

test('a plan whose time went by earlier today waits apart, and leaves Now to what is left to do', () => {
  // 2:10 PM: lunch was at 12:30, the call is at 4.
  const by = byId(
    place([
      item('lunch', { kind: 'plan', due: timed(25, 12, 30) }),
      item('call', { kind: 'plan', due: timed(25, 16) }),
      promise('slides', { due: timed(26, 10) })
    ])
  );
  assert.equal(by.lunch.place, 'apart', 'its time is over');
  assert.equal(by.lunch.group, 'overdue');
  assert.equal(by.call.place, 'now', 'later today still needs the user');
  assert.equal(by.slides.place, 'now');
});

test('the order runs by place, then score, then due, then newest found, and set-apart items by due', () => {
  const o = place([
    item('apart-later', { kind: 'scam', due: timed(28, 9), about: read({ stakes: 'high' }) }),
    item('apart-sooner', { kind: 'scam', due: timed(27, 9) }),
    item('undated', {}),
    item('older-found', { due: timed(26, 12), found: at(25, 8) }),
    item('newer-found', { due: timed(26, 12), found: at(25, 10) }),
    item('due-later', { due: timed(26, 13) }),
    item('stronger', { due: timed(26, 13), about: read({ stakes: 'high' }) }),
    item('now', { due: timed(24, 9) })
  ]);
  assert.deepEqual(
    o.items.map((p) => [p.id, p.place]),
    [
      ['now', 'now'],
      ['stronger', 'now'],
      ['newer-found', 'now'],
      ['older-found', 'today'],
      ['due-later', 'today'],
      ['undated', 'today'],
      ['apart-sooner', 'apart'],
      ['apart-later', 'apart']
    ]
  );
});

describe('the views over the one order', () => {
  // The views over the one order: Home, Your list and the menu bar only group what the order placed,
  // in its sequence, and say it in words. Each `Placed` here is written as the order gives it, so
  // these rows test the grouping and the words alone. Every time is local, so the lines read the
  // same in any time zone: "now" is 8:00 on Monday 23 November 2026. Every item is invented.
  const NOW = new Date(2026, 10, 23, 8, 0);
  /** A local time `day` days from Monday 23 November 2026. */
  const on = (day: number, h: number, m = 0) => new Date(2026, 10, 23 + day, h, m);
  const at = (day: number, h: number, m = 0) => on(day, h, m).toISOString();

  function item(over: Partial<KeeperView> & { id: string }): KeeperView {
    return {
      kind: 'promise',
      title: over.id,
      detail: null,
      who: null,
      app: null,
      due: null,
      due_day: null,
      due_text: null,
      status: 'open',
      confidence: 'heard',
      history: [],
      found: at(-3, 9),
      ask_again: false,
      sorter: 'rules',
      committed: false,
      reply: null,
      reply_at: null,
      ...over
    };
  }

  /** One item as the order placed it. */
  function placed(over: Partial<Placed> & Pick<Placed, 'id' | 'place'>): Placed {
    return {
      section: 'on-it',
      group: 'none',
      score: 50,
      why: '',
      whyWhole: '',
      touches: [],
      urgent: false,
      held: null,
      back: null,
      mark: null,
      nudge: false,
      clash: null,
      ...over
    };
  }

  const ordered = (items: Placed[], protectedUntil: string | null = null): Ordered => ({
    items,
    protected: protectedUntil,
    partial: []
  });

  /**
   * Every menu line this block makes, so its last row can read them all. Every read that fills
   * the list is on unless a row says otherwise.
   */
  const said: string[] = [];
  type MenuArgs = Parameters<typeof menuLinesOf>;
  const menuLines = (
    o: MenuArgs[0],
    open: MenuArgs[1],
    events: MenuArgs[2],
    now: MenuArgs[3],
    reads: MenuArgs[4] = { seesAll: true }
  ) => {
    const lines = menuLinesOf(o, open, events, now, reads);
    said.push(...lines);
    return lines;
  };

  test("Home's quiet line counts what is for today apart from what can wait", () => {
    const today = ['t1', 't2'];
    const wait = ['w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w7'];
    const open = [...today, ...wait, 'n1'].map((id) => item({ id }));
    const o = ordered([
      placed({ id: 'n1', place: 'now' }),
      ...today.map((id) => placed({ id, place: 'today' })),
      ...wait.map((id) => placed({ id, place: 'wait' }))
    ]);
    const home = homeView(o, open);
    assert.equal(home.rest, '2 for today · 7 can wait.');
    assert.deepEqual(
      home.today.map((e) => e.k.id),
      today
    );
    assert.deepEqual(
      home.wait.map((e) => e.k.id),
      wait
    );
    assert.equal(homeView(ordered([placed({ id: 'n1', place: 'now' })]), open).rest, null);
  });

  test('Home has room for a question in protected time when Now is not full', () => {
    const open = ['a', 'b', 'c', 'd'].map((id) => item({ id, kind: 'ask' }));
    const two = ordered(
      [
        placed({ id: 'a', place: 'now', urgent: true }),
        placed({ id: 'b', place: 'now', urgent: true }),
        placed({ id: 'd', place: 'wait', held: 'protected', back: at(1, 9) })
      ],
      at(1, 9)
    );
    assert.equal(homeView(two, open).askRoom, true);
    const full = ordered(
      ['a', 'b', 'c'].map((id) => placed({ id, place: 'now', urgent: true })),
      at(1, 9)
    );
    assert.equal(homeView(full, open).askRoom, false);
  });

  test('in protected time with nothing in Now, Home and the menu bar say the same sentence', () => {
    const evening = on(0, 19);
    const open = [item({ id: 'deck', title: 'Send the Halden deck', who: 'Sam', due: at(2, 17) })];
    const o = ordered(
      [placed({ id: 'deck', place: 'wait', held: 'protected', back: at(1, 9), group: 'week' })],
      at(1, 9)
    );
    const home = nowSentence(homeView(o, open).line, evening);
    assert.equal(home, 'This is your time. Work waits until tomorrow at 9 AM.');
    assert.deepEqual(menuLines(o, open, [], evening), [home]);
  });

  test('the protected-time line says the hour with AM or PM', () => {
    const line = (back: Date) => ({ count: 0, first: null, protected: back.toISOString() });
    assert.equal(
      nowSentence(line(on(1, 9)), on(0, 19)),
      'This is your time. Work waits until tomorrow at 9 AM.'
    );
    // A weekends hold: read on Saturday, or on Friday evening, work comes back on Monday.
    assert.equal(
      nowSentence(line(on(7, 9)), on(5, 11)),
      'This is your time. Work waits until Monday at 9 AM.'
    );
    assert.equal(
      nowSentence(line(on(7, 9)), on(4, 18)),
      'This is your time. Work waits until Monday at 9 AM.'
    );
    assert.equal(nowSentence({ count: 0, first: null, protected: null }, NOW), NOW_LINE.nothing);
  });

  test('a held item says when it comes back, today or tomorrow by the calendar day it is read on', () => {
    // Each return as the order gives it: back at 9 AM on the 24th, read at each time; at 9 AM the
    // item is no longer held and the order gives no return.
    const nine = at(1, 9);
    const cases: [string | null, Date, string | null][] = [
      [nine, on(0, 23, 30), 'back tomorrow at 9 AM'],
      // After midnight the 24th is today.
      [nine, on(1, 1), 'back today at 9 AM'],
      [nine, on(1, 2, 1), 'back today at 9 AM'],
      [nine, on(1, 5), 'back today at 9 AM'],
      [nine, on(1, 7), 'back today at 9 AM'],
      [nine, on(1, 8, 59), 'back today at 9 AM'],
      [null, on(1, 9), null]
    ];
    for (const [back, now, words] of cases) {
      assert.equal(BACK_LINE({ back }, now), words, `read ${now.toString().slice(0, 21)}`);
    }
  });

  test('a return a week or more off says its date in the one date style', () => {
    assert.equal(sayBack(at(10, 9), NOW), '3 Dec at 9 AM');
    assert.equal(sayBack(at(3, 9, 30), NOW), 'Thursday at 9:30 AM');
  });

  test('Your list keeps each section in the order, and Waiting on you starts with Home’s lead when it is an ask', () => {
    // Due order would put Kim first: the order puts Ana first, and the list keeps it.
    const open = [
      item({ id: 'ana', kind: 'ask', title: 'Reply to Ana', due: at(0, 17) }),
      item({ id: 'kim', kind: 'ask', title: 'Reply to Kim', due: at(0, 12) }),
      item({ id: 'deck', title: 'Send the deck', due: at(1, 9) }),
      item({ id: 'rent', title: 'Pay rent', due: at(0, 18) })
    ];
    const o = ordered([
      placed({ id: 'ana', place: 'now', section: 'waiting', group: 'today' }),
      placed({ id: 'kim', place: 'now', section: 'waiting', group: 'today' }),
      placed({ id: 'deck', place: 'today', section: 'on-it', group: 'tomorrow' }),
      placed({ id: 'rent', place: 'today', section: 'on-it', group: 'today' })
    ]);
    const list = listView(o, open);
    assert.deepEqual(
      list.sections.waiting.map((e) => e.k.id),
      ['ana', 'kim']
    );
    assert.equal(list.sections.waiting[0].k.id, homeView(o, open).now[0].k.id);
    assert.equal(list.waitingCount, 2);
    assert.deepEqual(
      list.sections['on-it'].map((e) => e.k.id),
      ['deck', 'rent']
    );
  });

  test("You're on it runs by due group, overdue first, each group in the order's sequence", () => {
    const ids = ['b', 'a', 'c', 'd'];
    const open = ids.map((id) => item({ id }));
    const o = ordered([
      placed({ id: 'd', place: 'today', group: 'tomorrow' }),
      placed({ id: 'a', place: 'now', group: 'overdue' }),
      placed({ id: 'c', place: 'wait', group: 'none' }),
      placed({ id: 'b', place: 'wait', group: 'tomorrow' })
    ]);
    assert.deepEqual(
      listView(o, open).onIt.map((g) => [g.group, g.items.map((e) => e.k.id)]),
      [
        ['overdue', ['a']],
        ['tomorrow', ['d', 'b']],
        ['none', ['c']]
      ]
    );
  });

  test('a catch-up dated plan stays off Home’s dates line until the user takes it on, and stays in Your list’s catch-up section with its date', () => {
    const dinner = item({
      id: 'dinner',
      kind: 'plan',
      title: 'Dinner',
      due: at(0, 19),
      catchup: true
    });
    const review = item({ id: 'review', kind: 'plan', title: 'Design review', due: at(0, 15) });
    const o = ordered([
      placed({ id: 'review', place: 'today', section: 'dates', group: 'today' }),
      placed({ id: 'dinner', place: 'apart', section: 'catchup', group: 'today' })
    ]);
    const notTaken = [dinner, review];
    assert.deepEqual(
      homeView(o, notTaken).dates.map((e) => e.k.id),
      ['review']
    );
    const kept = listView(o, notTaken).sections.catchup;
    assert.deepEqual(
      kept.map((e) => [e.k.id, e.p.group]),
      [['dinner', 'today']]
    );
    const taken = [{ ...dinner, committed: true }, review];
    assert.deepEqual(
      homeView(o, taken).dates.map((e) => e.k.id),
      ['review', 'dinner']
    );
    // A date already in Now is not said again on the dates line.
    const inNow = ordered([
      placed({ id: 'review', place: 'now', section: 'dates', group: 'today' })
    ]);
    assert.deepEqual(homeView(inNow, [review]).dates, []);
  });

  test('Your list shows no Slipping mark and no nudge', () => {
    const open = [item({ id: 'deck', title: 'Halden deck', who: 'Sam', due: at(-2, 17) })];
    const o = ordered([
      placed({
        id: 'deck',
        place: 'now',
        group: 'overdue',
        urgent: true,
        mark: 'slipping',
        nudge: true
      })
    ]);
    const [entry] = listView(o, open).sections['on-it'];
    assert.equal(entry.k.id, 'deck');
    assert.equal(entry.p.group, 'overdue');
    assert.ok(!('mark' in entry.p), 'no mark');
    assert.ok(!('nudge' in entry.p), 'no nudge');
  });

  test("You're on it leaves out a catch-up item, even one the user took on", () => {
    const open = [
      item({
        id: 'old',
        title: 'Send the old deck',
        committed: true,
        catchup: true,
        due: at(-1, 9)
      }),
      item({ id: 'new', title: 'Send the new deck', committed: true, due: at(1, 9) })
    ];
    const o = ordered([
      placed({ id: 'new', place: 'today', section: 'on-it', group: 'tomorrow' }),
      placed({ id: 'old', place: 'apart', section: 'catchup', group: 'overdue' })
    ]);
    const list = listView(o, open);
    assert.deepEqual(
      list.sections.catchup.map((e) => e.k.id),
      ['old']
    );
    assert.deepEqual(
      list.sections['on-it'].map((e) => e.k.id),
      ['new']
    );
    assert.deepEqual(
      list.onIt.flatMap((g) => g.items.map((e) => e.k.id)),
      ['new']
    );
  });

  test('the menu bar counts only overdue promises, and says overdue', () => {
    const open = [
      item({ id: 'deck', title: 'Halden deck', who: 'Sam', due: at(-2, 17) }),
      item({
        id: 'ask',
        kind: 'ask',
        title: 'Send Ana the notes',
        committed: true,
        due: at(-1, 9)
      }),
      item({ id: 'soon', title: 'Call the bank', who: 'Kim', due: at(0, 11) })
    ];
    const o = ordered([
      placed({ id: 'deck', place: 'now', group: 'overdue', urgent: true, mark: 'slipping' }),
      placed({ id: 'ask', place: 'now', group: 'overdue', urgent: true, mark: 'slipping' }),
      placed({ id: 'soon', place: 'now', group: 'today', urgent: true, mark: 'due-soon' })
    ]);
    assert.equal(menuLines(o, open, [], NOW)[0], '1 promise overdue: Halden deck');
  });

  test('the menu bar gets at most three short lines: overdue promises, the next meeting, then Now', () => {
    const open = [
      item({ id: 's1', title: 'Halden deck', who: 'Sam', due: at(-2, 17) }),
      item({
        id: 'h',
        kind: 'ask',
        title: 'Send the Halden deck',
        committed: true,
        due: at(0, 13)
      }),
      item({ id: 'a', kind: 'ask', title: 'Reply to Ana', found: at(0, 7) })
    ];
    const events: OrderEvent[] = [{ at: at(0, 9, 30), title: 'Design review', minutes: 60 }];
    const o = ordered([
      placed({ id: 'h', place: 'now', group: 'today' }),
      placed({ id: 'a', place: 'now', section: 'waiting' }),
      placed({ id: 's1', place: 'today', group: 'overdue', mark: 'slipping' })
    ]);
    assert.deepEqual(menuLines(o, open, events, NOW), [
      '1 promise overdue: Halden deck',
      'Next meeting: Design review, 9:30 AM',
      '2 things need you now: Send the Halden deck'
    ]);

    const long = 'A promise with a title that runs well past what the menu bar can show';
    const cut = menuLines(
      ordered([placed({ id: 'x', place: 'now', group: 'overdue', mark: 'slipping' })]),
      [item({ id: 'x', title: long, who: 'Sam', due: at(-2, 17) })],
      [],
      NOW
    );
    assert.equal(cut.length, 2);
    for (const line of cut) {
      assert.ok(Array.from(line).length <= MENU.width, line);
      assert.ok(line.endsWith('...'));
    }
    assert.deepEqual(menuLines(ordered([]), [], [], NOW), [NOW_LINE.nothing]);
  });

  test('with a read that fills the list off, the menu bar sends the user to Home instead of saying nothing needs them, whole', () => {
    const unseen = menuLines(ordered([]), [], [], NOW, { seesAll: false });
    assert.deepEqual(unseen, ["Uuli can't see everything yet. Open Home to see why."]);
    assert.ok(Array.from(unseen[0]).length <= MENU.width, 'the line fits the menu');
    // What Uuli can see is still said: a count of what needs the user, and protected time.
    const one = ordered([placed({ id: 'a', place: 'now', section: 'waiting' })]);
    const ask = [item({ id: 'a', kind: 'ask', title: 'Reply to Ana' })];
    assert.deepEqual(menuLines(one, ask, [], NOW, { seesAll: false }), [
      '1 thing needs you now: Reply to Ana'
    ]);
    const [held] = menuLines(ordered([], at(0, 17)), [], [], NOW, { seesAll: false });
    assert.match(held, /^This is your time\. Work waits until /);
  });

  test('the menu bar names the next meeting as the soonest timed event today that has not started, never an all-day one, and counts no meetings', () => {
    const events: OrderEvent[] = [
      { at: at(0, 15), title: 'Board call', minutes: 30 },
      { at: at(0, 9), title: 'Offsite', minutes: null },
      { at: at(0, 7, 30), title: 'Standup', minutes: 60 },
      { at: at(1, 8, 30), title: 'Tomorrow sync', minutes: 30 },
      { at: at(0, 11), title: 'Design review', minutes: 60 }
    ];
    const first = (evs: OrderEvent[], now: Date) => menuLines(ordered([]), [], evs, now);
    assert.deepEqual(first(events, NOW), ['Next meeting: Design review, 11 AM', NOW_LINE.nothing]);
    assert.deepEqual(first(events.slice(1, 4), NOW), [NOW_LINE.nothing]);
    // Today is the user's day, which turns at 4 AM: at 11 PM a call at 12:30 AM is still today, and
    // at 1 AM a meeting at 10 AM is tomorrow's.
    const late: OrderEvent = { at: at(1, 0, 30), title: 'Late call', minutes: 30 };
    assert.deepEqual(first([late], on(0, 23)), [
      'Next meeting: Late call, 12:30 AM',
      NOW_LINE.nothing
    ]);
    const morning: OrderEvent = { at: at(1, 10), title: 'Ten o’clock', minutes: 30 };
    assert.deepEqual(first([morning], on(1, 1)), [NOW_LINE.nothing]);
  });

  test('Home and the menu bar count Now the same, from the order', () => {
    const open = [
      item({ id: 'deck', title: 'Send the Halden deck', committed: true, due: at(0, 17) }),
      item({ id: 'ana', kind: 'ask', title: 'Reply to Ana', found: at(0, 7) }),
      item({ id: 'kim', kind: 'ask', title: 'Reply to Kim', found: at(0, 7) }),
      item({ id: 'review', kind: 'plan', title: 'Design review', due: at(0, 9, 30) })
    ];
    const o = ordered([
      placed({ id: 'deck', place: 'now', group: 'today' }),
      placed({ id: 'ana', place: 'now', section: 'waiting' }),
      placed({ id: 'review', place: 'now', section: 'dates', group: 'today' }),
      placed({ id: 'kim', place: 'today', section: 'waiting' })
    ]);
    const home = homeView(o, open);
    assert.deepEqual(
      home.now.map((e) => e.k.id),
      ['deck', 'ana', 'review']
    );
    assert.deepEqual(home.line, { count: 3, first: 'Send the Halden deck', protected: null });
    const last = menuLines(o, open, [], NOW).at(-1);
    assert.equal(last, '3 things need you now: Send the Halden deck');
    assert.equal(last, nowSentence(home.line, NOW));
  });

  test('a committed item from the catch-up takes no place on Home', () => {
    const open = [
      item({ id: 'c1', title: 'Send the old deck', due: at(-1, 9), catchup: true }),
      item({ id: 'c2', kind: 'ask', committed: true, due: at(-3, 9), catchup: true }),
      item({ id: 'p1', title: 'Pay rent', due: at(2, 10) })
    ];
    const o = ordered([
      placed({ id: 'p1', place: 'wait', group: 'week' }),
      placed({ id: 'c1', place: 'apart', section: 'catchup', group: 'overdue' }),
      placed({ id: 'c2', place: 'apart', section: 'catchup', group: 'overdue' })
    ]);
    const home = homeView(o, open);
    const shown = [...home.now, ...home.today, ...home.wait, ...home.quiet, ...home.dates];
    assert.deepEqual(
      shown.map((e) => e.k.id),
      ['p1']
    );
    assert.deepEqual(menuLines(o, open, [], NOW), [NOW_LINE.nothing]);
  });

  // Runs last: it reads every menu line the rows above made.
  test("the menu bar's lines carry no Yesterday clause", () => {
    const open = [item({ id: 'y', title: 'Halden notes', who: 'Sam', due: at(-1, 17) })];
    const o = ordered([placed({ id: 'y', place: 'now', group: 'overdue', mark: 'slipping' })]);
    menuLines(o, open, [{ at: at(-1, 15), title: 'Review call', minutes: 30 }], NOW);
    assert.ok(said.length > 10, `read ${said.length} lines`);
    for (const line of said) assert.doesNotMatch(line, /yesterday/i, line);
  });
});
