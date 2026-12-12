import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Due } from '@uuli/contract';
import {
  filledButton,
  openAt,
  pickAt,
  PICKERS,
  type HomeButton,
  type HomePage
} from '../src/lib/keepers/filled.ts';
import { dueChoices } from '../src/lib/keepers/types.ts';

// The New date picker's quick choices. Every time is local; Monday 23 November 2026 starts the week.
const at = (day: number, h: number, m = 0) => new Date(2026, 10, 23 + day, h, m);
const labels = (now: Date, opts?: Parameters<typeof dueChoices>[1]) =>
  dueChoices(now, opts).map((c) => c.label);

test('at 9:30 PM, "Tonight, 9 PM" is not offered and tomorrow comes first', () => {
  assert.deepEqual(labels(at(0, 21, 30)), [
    'Tomorrow, 9 AM',
    'End of the week',
    'Next Monday, 9 AM',
    'No date'
  ]);
});

test('each hour band offers the next time still ahead today', () => {
  assert.equal(labels(at(0, 8))[0], 'Today, 5 PM');
  assert.equal(labels(at(0, 18))[0], 'Tonight, 9 PM');
  // A Friday evening: the Friday choice has passed too.
  assert.deepEqual(labels(at(4, 18)), [
    'Tonight, 9 PM',
    'Tomorrow, 9 AM',
    'Next Monday, 9 AM',
    'No date'
  ]);
});

test('after midnight the choices count the calendar day: today is the day just begun', () => {
  // 12:30 AM on Tuesday is Tuesday: "Today, 5 PM" is Tuesday's and "Tomorrow, 9 AM" Wednesday's.
  const choices = dueChoices(at(1, 0, 30));
  assert.deepEqual(
    choices.map((c) => c.label),
    ['Today, 5 PM', 'Tomorrow, 9 AM', 'End of the week', 'Next Monday, 9 AM', 'No date']
  );
  assert.deepEqual(
    choices.map((c) => c.iso),
    [
      at(1, 17).toISOString(),
      at(2, 9).toISOString(),
      at(4, 17).toISOString(),
      at(7, 9).toISOString(),
      null
    ]
  );
});

test('no choice is ever a time already past, and no two set the same time, at any hour of any day of the week', () => {
  for (let day = 0; day < 7; day++) {
    for (let minute = 0; minute < 24 * 60; minute += 30) {
      const now = at(day, 0, minute);
      const choices = dueChoices(now);
      for (const c of choices) {
        if (c.iso) assert.ok(new Date(c.iso) > now, `${c.label} offered at ${now.toString()}`);
      }
      const isos = choices.map((c) => c.iso);
      assert.equal(new Set(isos).size, isos.length, `offered at ${now.toString()}: ${labels(now)}`);
    }
  }
});

test('on a Sunday no two choices set the same time', () => {
  // Sunday 29 November at 10 PM: tomorrow at 9 AM is next Monday at 9 AM, so it is offered once.
  const choices = dueChoices(at(6, 22));
  assert.deepEqual(
    choices.map((c) => c.label),
    ['Tomorrow, 9 AM', 'End of the week', 'No date']
  );
  assert.deepEqual(
    choices.map((c) => c.iso),
    [at(7, 9).toISOString(), at(11, 17).toISOString(), null]
  );
});

test("I'll do it offers the asker's own due first, a day as a day and a time as a time", () => {
  // Asked for Tuesday 1 December, all day, on Sunday evening.
  const day = dueChoices(at(6, 22), { asked: { day: '2026-12-01' } });
  assert.deepEqual(day[0], { label: 'Tue, as asked', iso: '2026-12-01' });
  assert.deepEqual(
    day.slice(1).map((c) => c.label),
    ['Tomorrow, 9 AM', 'End of the week', 'No date']
  );

  // Asked for tomorrow at 9 AM: the plain "Tomorrow, 9 AM" is the same time, so it goes.
  const nine = at(7, 9).toISOString();
  assert.deepEqual(labels(at(6, 22), { asked: { at: nine } }), [
    'Tomorrow, 9 AM, as asked',
    'End of the week',
    'No date'
  ]);

  // Asked for today, all day: late in the evening the day has not ended, so it is still offered.
  assert.deepEqual(dueChoices(at(6, 23, 30), { asked: { day: '2026-11-29' } })[0], {
    label: 'Today, as asked',
    iso: '2026-11-29'
  });
});

test('an ask whose due has passed, or that named none, gets the usual choices', () => {
  const usual = labels(at(6, 22));
  assert.deepEqual(labels(at(6, 22), { asked: { day: '2026-11-27' } }), usual, 'an all-day due');
  assert.deepEqual(
    labels(at(6, 22), { asked: { at: at(6, 21).toISOString() } }),
    usual,
    'a time an hour ago'
  );
  assert.deepEqual(labels(at(6, 22), { asked: null }), usual, 'no due');
});

// Tuesday's 9 AM is "Tomorrow, 9 AM" at noon on Monday and at 11:30 PM on Monday.
const NOON_AND_AFTER_MIDNIGHT = [at(0, 12), at(0, 23, 30)];
const TUESDAY_NINE = at(1, 9).toISOString();

test('New date does not offer the time the item is already due', () => {
  for (const now of NOON_AND_AFTER_MIDNIGHT) {
    const usual = labels(now);
    assert.ok(usual.includes('Tomorrow, 9 AM'), `offered at ${now.toString()} with no due given`);
    assert.deepEqual(
      labels(now, { newDate: { due: { at: TUESDAY_NINE } } }),
      usual.filter((l) => l !== 'Tomorrow, 9 AM'),
      `at ${now.toString()}`
    );
  }
});

test('New date on an item due at another time, or on a day, offers every usual choice', () => {
  for (const now of NOON_AND_AFTER_MIDNIGHT) {
    const usual = labels(now);
    const dues: Due[] = [{ at: at(1, 10).toISOString() }, { day: '2026-11-24' }];
    for (const due of dues) {
      assert.deepEqual(labels(now, { newDate: { due } }), usual, JSON.stringify(due));
    }
  }
});

test('New date on an item with no due does not offer No date', () => {
  for (const now of NOON_AND_AFTER_MIDNIGHT) {
    assert.deepEqual(
      labels(now, { newDate: { due: null } }),
      labels(now).filter((l) => l !== 'No date'),
      `at ${now.toString()}`
    );
  }
});

test("I'll do it still offers the asker's own due when the item is already due then", () => {
  for (const now of NOON_AND_AFTER_MIDNIGHT) {
    assert.equal(labels(now, { asked: { at: TUESDAY_NINE } })[0], 'Tomorrow, 9 AM, as asked');
  }
});

// Home's one filled button. Every button Home and the sidebar's Breather can fill, by who holds
// it: a test renders no component, so each state is the page's state given to `filledButton`.
const BUTTONS: HomeButton[] = ['picker', 'back', 'ready', 'lead', 'idea', 'start'];
const filledIn = (p: HomePage) => BUTTONS.filter((b) => filledButton(p) === b);
const rest: HomePage = { open: null, lead: true, draft: false, noting: 'on' };

test('Home shows exactly one filled button in every state, and one picker open at a time', () => {
  const states: [string, HomePage, HomeButton][] = [
    ['at rest, the lead', rest, 'lead'],
    ['New date open on the lead', { ...rest, open: pickAt(null, 'a', 'new-date') }, 'picker'],
    ['New date open on another row', { ...rest, open: pickAt(null, 'b', 'new-date') }, 'picker'],
    ['Then open on the lead', { ...rest, open: pickAt(null, 'a', 'when') }, 'picker'],
    ['Then open on another row', { ...rest, open: pickAt(null, 'b', 'when') }, 'picker'],
    ['a draft ready, nothing open', { ...rest, draft: true }, 'ready'],
    [
      'a picker open with a draft ready',
      { ...rest, draft: true, open: pickAt(null, 'a', 'when') },
      'picker'
    ],
    ["Tell's box open", { ...rest, open: pickAt(null, 'a', 'change') }, 'picker'],
    // Home passes the scam row's Yes `filled={false}`, so at rest the lead keeps the button.
    ["the scam row's Still on? at rest", rest, 'lead'],
    ["the scam row's new-date box open", { ...rest, open: pickAt(null, 's', 'moved') }, 'picker'],
    // Uuli's idea holds the button over the lead, unless the lead is overdue.
    ['an idea showing over the lead', { ...rest, idea: true }, 'idea'],
    ['an idea showing over an overdue lead', { ...rest, idea: true, overdue: true }, 'lead'],
    ['an idea with a draft ready', { ...rest, idea: true, draft: true }, 'ready'],
    [
      'an idea with a picker open',
      { ...rest, idea: true, open: pickAt(null, 'a', 'when') },
      'picker'
    ],
    ['an idea with nothing in Now', { ...rest, lead: false, idea: true }, 'idea'],
    ['an idea while noting is off', { ...rest, lead: false, idea: true, noting: 'off' }, 'idea']
  ];
  for (const [name, page, one] of states) assert.deepEqual(filledIn(page), [one], name);
  for (const kind of PICKERS) {
    assert.deepEqual(filledIn({ ...rest, open: pickAt(null, 'a', kind) }), ['picker'], kind);
  }

  // A second picker opened while one is open is the one open picker, and its Set the one button.
  const second = pickAt(pickAt(null, 'a', 'new-date'), 'b', 'when');
  assert.deepEqual(second, { row: 'b', kind: 'when' });
  assert.equal(openAt(second, 'a'), null);
  assert.deepEqual(filledIn({ ...rest, open: second }), ['picker']);
  // A row closing late never shuts another row's picker.
  assert.deepEqual(pickAt(second, 'a', null), second);

  // A picker opened during a breather holds the button while open; I'm back takes it back after.
  const paused: HomePage = { ...rest, noting: 'paused' };
  const opened = pickAt(paused.open, 'a', 'new-date');
  assert.deepEqual(filledIn({ ...paused, open: opened }), ['picker']);
  assert.deepEqual(filledIn({ ...paused, open: pickAt(opened, 'a', null) }), ['back']);
});

test("the Breather's Start and I'm back count in Home's one filled button", () => {
  // Not noting the day: the Breather shows Start, and the lead's button is still the one.
  assert.deepEqual(filledIn({ ...rest, noting: 'off' }), ['lead']);
  assert.deepEqual(filledIn({ ...rest, noting: 'off', draft: true }), ['ready']);
  // Start is the one only when the page offers no button of its own.
  assert.deepEqual(filledIn({ ...rest, lead: false, noting: 'off' }), ['start']);
  // On a breather, I'm back is the one, with the lead's and a ready reply's outlined.
  assert.deepEqual(filledIn({ ...rest, noting: 'paused', draft: true }), ['back']);
  // Noting the day, the Breather shows no filled button, and an empty page has none.
  assert.deepEqual(filledIn({ ...rest, lead: false }), []);
});
