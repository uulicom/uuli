// `settle` as a table: for every slot, the entitled settle and anyone else opens the slot; an
// unsure binding or a softer force opens it too; the user's word beats the calendar and carries
// it along; and a later word from anyone else, or a calendar that moves again, reopens the slot.
// Every person, event and item here is invented.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  SLOTS,
  type Claim,
  type ClaimId,
  type JsonValue,
  type Slot,
  type SubjectId
} from '@uuli/contract';
import { ENTITLED, settle, type Base, type Role } from '../src/lib/server/truth/settle.ts';

const ASKER = 'person:e:p-asker';
const PARTNER = 'person:e:p-partner';
const STRANGER = 'person:e:p-stranger';
const NAMED = 'e:p-named';

let seq = 0;
function claim(over: Partial<Claim> & Pick<Claim, 'slot' | 'value' | 'source'>): Claim {
  seq++;
  return {
    id: `c:${seq}` as ClaimId,
    subject: 'item:k1',
    about: [],
    text: 'A claim.',
    words: null,
    wordsBy: null,
    origin: null,
    force: 'settles',
    bound: 'exact',
    status: 'standing',
    saidAt: `2026-12-01T10:${String(seq % 60).padStart(2, '0')}:00.000Z`,
    validFrom: null,
    validTo: null,
    over: null,
    question: null,
    confidence: null,
    evidence: [],
    receipts: [],
    seq,
    ...over
  };
}

/** A subject and value for each slot, and a second value that differs. */
const CASES: Record<Slot, { subject: SubjectId; a: JsonValue; b: JsonValue }> = {
  'event.start': {
    subject: 'event:4@2026-12-10T10:00:00.000Z',
    a: { at: '2026-12-10T10:00:00.000Z' },
    b: { at: '2026-12-10T10:20:00.000Z' }
  },
  'event.place': { subject: 'event:4@x', a: { place: 'Hall B' }, b: { place: 'The library' } },
  'event.on': { subject: 'event:4@x', a: { on: true }, b: { on: false } },
  'event.attending': { subject: 'event:4@x', a: { going: true }, b: { going: false } },
  'item.status': { subject: 'item:k1', a: { status: 'open' }, b: { status: 'done' } },
  'item.due': {
    subject: 'item:k1',
    a: { due: { day: '2026-12-11' } },
    b: { due: { day: '2026-12-14' } }
  },
  'item.owner': { subject: 'item:k1', a: { owner: 'them' }, b: { owner: 'you' } },
  'item.summary': {
    subject: 'item:k1',
    a: { summary: 'Bring the folding chairs' },
    b: { summary: 'Bring twelve folding chairs' }
  },
  'person.relation': { subject: NAMED, a: { relation: 'neighbour' }, b: { relation: 'cousin' } },
  'person.name': { subject: NAMED, a: { name: 'Dot' }, b: { name: 'Dorothy' } },
  'routine.when': {
    subject: 'routine:pottery',
    a: { weekdays: [3], time: '19:00' },
    b: { weekdays: [4], time: '19:00' }
  },
  'activity.state': {
    subject: 'activity:pottery',
    a: { active: true },
    b: { active: false, since: '2026-11-01' }
  }
};

/** The party who plays each role on the base below. */
const PLAYER: Record<Role, string> = {
  you: 'you',
  organiser: 'calendar',
  asker: ASKER,
  agreed: PARTNER,
  subject: `person:${NAMED}`,
  messaged: 'person:e:p-messenger'
};

/** A base with every part played, and the slot's first value on record. */
function baseFor(slot: Slot, withValue = true, organiser: 'them' | 'you' = 'them'): Base {
  const c = CASES[slot];
  return {
    subject: c.subject,
    slots: withValue ? { [slot]: { value: c.a, by: 'record' } } : {},
    parties: { organiser, asker: ASKER, agreed: ['you', PARTNER] }
  };
}

/** `messaged` plays only on an entry the user made themselves: the base for each role. */
const baseAs = (slot: Slot, role: Role) =>
  baseFor(slot, true, role === 'messaged' ? 'you' : 'them');

describe('every ENTITLED row', () => {
  for (const slot of SLOTS) {
    const c = CASES[slot];
    for (const role of ENTITLED[slot])
      test(`${slot}: the ${role} settles it`, () => {
        const said = claim({
          slot,
          value: c.b,
          source: PLAYER[role] as Claim['source'],
          origin: role === 'messaged' ? 'messages' : null,
          subject: c.subject
        });
        const s = settle(baseAs(slot, role), [said]);
        assert.deepEqual(s.slots[slot]?.value, c.b);
        assert.equal(s.slots[slot]?.contested, false);
        assert.equal(s.statuses.get(said.id), 'standing');
      });
    for (const role of (Object.keys(PLAYER) as Role[]).filter((r) => !ENTITLED[slot].includes(r)))
      test(`${slot}: the ${role} is not entitled, so it is open with both sides`, () => {
        const said = claim({
          slot,
          value: c.b,
          source: PLAYER[role] as Claim['source'],
          origin: role === 'messaged' ? 'messages' : null,
          subject: c.subject
        });
        const s = settle(baseAs(slot, role), [said]);
        const now = s.slots[slot];
        assert.deepEqual(now?.value, c.a, 'the slot keeps its value');
        assert.equal(now?.contested, true);
        assert.deepEqual(
          now?.sides.map((x) => x.value),
          [c.a, c.b]
        );
        assert.equal(s.statuses.get(said.id), 'contested');
      });
    test(`${slot}: a stranger is never entitled`, () => {
      const said = claim({ slot, value: c.b, source: STRANGER, subject: c.subject });
      const s = settle(baseFor(slot), [said]);
      assert.equal(s.slots[slot]?.contested, true);
    });
  }
});

describe('the three tests', () => {
  const slot: Slot = 'item.due';
  const { a, b } = CASES[slot];
  test('an unsure binding asks, even from the user', () => {
    const said = claim({ slot, value: b, source: 'you', bound: 'unsure' });
    const s = settle(baseFor(slot), [said]);
    assert.equal(s.slots[slot]?.contested, true);
    assert.deepEqual(s.slots[slot]?.value, a);
  });
  for (const force of ['states', 'tentative', 'asks'] as const)
    test(`a claim that ${force} rather than settles leaves it open`, () => {
      const said = claim({ slot, value: b, source: ASKER, force });
      assert.equal(settle(baseFor(slot), [said]).slots[slot]?.contested, true);
    });
  test('a sure binding settles like a press', () => {
    const said = claim({ slot, value: b, source: ASKER, bound: 'sure' });
    assert.equal(settle(baseFor(slot), [said]).slots[slot]?.contested, false);
  });
  test('a claim that agrees with the record opens nothing', () => {
    const said = claim({ slot, value: a, source: STRANGER, force: 'tentative' });
    const s = settle(baseFor(slot), [said]);
    assert.equal(s.slots[slot]?.contested, false);
    assert.equal(s.statuses.get(said.id), 'standing');
  });
});

describe('the calendar and the user', () => {
  const subject: SubjectId = 'event:9@2026-12-10T10:00:00.000Z';
  const calendarAt = { at: '2026-12-10T10:00:00.000Z' };
  const toldAt = { at: '2026-12-10T10:20:00.000Z' };
  const base = (value: JsonValue): Base => ({
    subject,
    slots: { 'event.start': { value, by: 'calendar' } },
    parties: { organiser: 'them' }
  });

  test("the user's word beats the calendar, and the calendar's value rides along", () => {
    const told = claim({
      subject,
      slot: 'event.start',
      value: toldAt,
      source: 'you',
      over: calendarAt
    });
    const now = settle(base(calendarAt), [told]).slots['event.start'];
    assert.deepEqual(now?.value, toldAt);
    assert.equal(now?.contested, false);
    assert.deepEqual(now?.also, [{ value: calendarAt, source: 'calendar' }]);
  });

  test('the organiser moving their own plan after the user spoke moves it, the user’s time beside it', () => {
    const told = claim({
      subject,
      slot: 'event.start',
      value: toldAt,
      source: 'you',
      over: calendarAt
    });
    const moved = { at: '2026-12-10T11:00:00.000Z' };
    const now = settle(base(moved), [told]).slots['event.start'];
    assert.equal(now?.contested, false);
    assert.deepEqual(now?.value, moved, 'the calendar is the organiser’s own record');
    assert.deepEqual(
      now?.also.map((s) => s.value),
      [toldAt]
    );
  });

  test('a list row that moved after the user spoke reopens the slot: anyone may have moved it', () => {
    const itemBaseAt = (day: string): Base => ({
      subject: 'item:k1',
      slots: { 'item.due': { value: { due: { day } }, by: 'record' } },
      parties: { asker: ASKER }
    });
    const told = claim({
      slot: 'item.due',
      value: { due: { day: '2026-12-12' } },
      source: 'you',
      over: { due: { day: '2026-12-11' } }
    });
    const now = settle(itemBaseAt('2026-12-15'), [told]).slots['item.due'];
    assert.equal(now?.contested, true);
    assert.deepEqual(now?.value, { due: { day: '2026-12-12' } });
  });

  test('the calendar coming round to the user agrees, with nothing beside it', () => {
    const told = claim({
      subject,
      slot: 'event.start',
      value: toldAt,
      source: 'you',
      over: calendarAt
    });
    const now = settle(base(toldAt), [told]).slots['event.start'];
    assert.equal(now?.contested, false);
    assert.deepEqual(now?.also, []);
  });

  test('the same instant written two ways is one value', () => {
    const told = claim({
      subject,
      slot: 'event.start',
      value: { at: '2026-12-10T10:00:00Z' },
      source: STRANGER,
      force: 'tentative'
    });
    assert.equal(settle(base(calendarAt), [told]).slots['event.start']?.contested, false);
  });
});

describe('new evidence after the user’s claim', () => {
  const slot: Slot = 'item.due';
  const { b } = CASES[slot];
  const later = { due: { day: '2026-12-20' } };

  test('the asker’s later settling word stands over the user’s, with the user’s value beside it', () => {
    const mine = claim({ slot, value: b, source: 'you' });
    const theirs = claim({ slot, value: later, source: ASKER });
    const s = settle(baseFor(slot), [mine, theirs]);
    const now = s.slots[slot];
    assert.deepEqual(now?.value, later);
    assert.equal(now?.contested, false);
    // The user's value first, then the list row's own.
    assert.deepEqual(
      now?.also.map((x) => x.value),
      [b, CASES[slot].a]
    );
    assert.equal(s.statuses.get(mine.id), 'superseded');
    assert.equal(s.statuses.get(theirs.id), 'standing');
    assert.deepEqual(s.links, [{ from: theirs.id, to: mine.id, kind: 'supersedes' }]);
  });

  test('the asker withdrawing their own ask closes it over the user’s yes', () => {
    const status: Slot = 'item.status';
    const mine = claim({ slot: status, value: { status: 'open' }, source: 'you' });
    const never = claim({ slot: status, value: { status: 'dismissed' }, source: ASKER });
    const now = settle(baseFor(status), [mine, never]).slots[status];
    assert.deepEqual(now?.value, { status: 'dismissed' });
    assert.equal(now?.contested, false);
  });

  test('someone not entitled after the user opens it, and the user’s word holds meanwhile', () => {
    const mine = claim({ slot, value: b, source: 'you' });
    const theirs = claim({ slot, value: later, source: STRANGER });
    const s = settle(baseFor(slot), [mine, theirs]);
    const now = s.slots[slot];
    assert.deepEqual(now?.value, b);
    assert.equal(now?.contested, true);
    assert.deepEqual(
      now?.sides.map((x) => x.value),
      [b, later]
    );
    assert.deepEqual(s.links, [{ from: theirs.id, to: mine.id, kind: 'contests' }]);
  });

  test('an entitled word that does not settle opens it, both sides shown', () => {
    const mine = claim({ slot, value: b, source: 'you' });
    const maybe = claim({ slot, value: later, source: ASKER, force: 'tentative' });
    const now = settle(baseFor(slot), [mine, maybe]).slots[slot];
    assert.equal(now?.contested, true);
    assert.deepEqual(now?.value, b);
  });

  test('the user answering an open slot settles it and supersedes both earlier sides', () => {
    const mine = claim({ slot, value: b, source: 'you' });
    const theirs = claim({ slot, value: later, source: STRANGER });
    const answer = claim({ slot, value: later, source: 'you' });
    const s = settle(baseFor(slot), [mine, theirs, answer]);
    assert.deepEqual(s.slots[slot]?.value, later);
    assert.equal(s.slots[slot]?.contested, false);
    assert.equal(s.statuses.get(mine.id), 'superseded');
    assert.equal(s.statuses.get(theirs.id), 'superseded');
    assert.equal(s.statuses.get(answer.id), 'standing');
  });

  test("the user's later word replaces an entitled person's, without asking", () => {
    const theirs = claim({ slot, value: later, source: ASKER });
    const mine = claim({ slot, value: b, source: 'you' });
    const s = settle(baseFor(slot), [theirs, mine]);
    assert.deepEqual(s.slots[slot]?.value, b);
    assert.equal(s.slots[slot]?.contested, false);
    assert.deepEqual(s.links, [{ from: mine.id, to: theirs.id, kind: 'supersedes' }]);
  });

  test('on a plan, either side’s latest word stands until the other disputes the user', () => {
    const first = claim({ slot, value: b, source: PARTNER });
    const second = claim({ slot, value: later, source: PARTNER });
    const s = settle(baseFor(slot), [first, second]);
    assert.deepEqual(s.slots[slot]?.value, later);
    assert.equal(s.statuses.get(first.id), 'superseded');
  });

  test('a claim out of play (undone, ended or retired) is passed over', () => {
    for (const status of ['undone', 'ended', 'retired'] as const) {
      const gone = claim({ slot, value: b, source: 'you', status });
      const s = settle(baseFor(slot), [gone]);
      assert.equal(s.statuses.has(gone.id), false);
      assert.deepEqual(s.slots[slot]?.value, CASES[slot].a);
    }
  });

  test('prose claims are left to links', () => {
    const prose = claim({ slot: null, value: null, source: 'you' });
    assert.equal(settle(baseFor(slot), [prose]).statuses.size, 0);
  });

  test('a slot with no record and only an unentitled word is open with one side', () => {
    const said = claim({
      subject: 'routine:pottery',
      slot: 'routine.when',
      value: CASES['routine.when'].b,
      source: STRANGER
    });
    const now = settle({ subject: 'routine:pottery', slots: {}, parties: {} }, [said]).slots[
      'routine.when'
    ];
    assert.equal(now?.value, null);
    assert.equal(now?.contested, true);
    assert.equal(now?.sides.length, 1);
  });

  test('the same base and claims always settle the same way, in any order given', () => {
    const one = claim({ slot, value: b, source: 'you' });
    const two = claim({ slot, value: later, source: ASKER });
    const three = claim({ slot, value: { due: null }, source: STRANGER, force: 'tentative' });
    const a = settle(baseFor(slot), [one, two, three]);
    const z = settle(baseFor(slot), [three, two, one]);
    assert.deepEqual(a.slots, z.slots);
    assert.deepEqual([...a.statuses].sort(), [...z.statuses].sort());
  });
});

describe('a message that moves an entry the user made', () => {
  const at = (iso: string) => ({ at: iso });
  const own = (): Base => ({
    subject: 'event:e1',
    slots: { 'event.start': { value: at('2026-12-11T11:00:00.000Z'), by: 'calendar' } },
    parties: { organiser: 'you' }
  });
  const moved = (over: Partial<Claim> = {}) =>
    claim({
      slot: 'event.start',
      subject: 'event:e1',
      value: at('2026-12-09T11:00:00.000Z'),
      source: 'person:e:p-colleague',
      origin: 'messages',
      ...over
    });

  test("a person they know moving it settles it, the calendar's time kept beside", () => {
    const s = settle(own(), [moved()]).slots['event.start'];
    assert.deepEqual(s?.value, at('2026-12-09T11:00:00.000Z'));
    assert.equal(s?.contested, false);
    assert.deepEqual(
      s?.also.map((x) => x.value),
      [at('2026-12-11T11:00:00.000Z')]
    );
  });

  test("on an invitation the message only opens the question: the organiser's record holds", () => {
    const invite: Base = { ...own(), parties: { organiser: 'them' } };
    const s = settle(invite, [moved()]).slots['event.start'];
    assert.equal(s?.contested, true);
  });

  test("a person's word that came from anywhere but a message leaves it open", () => {
    const s = settle(own(), [moved({ origin: 'chat' })]).slots['event.start'];
    assert.equal(s?.contested, true);
  });

  test('bound unsure (two events read alike) it asks, showing both', () => {
    const s = settle(own(), [moved({ bound: 'unsure' })]).slots['event.start'];
    assert.equal(s?.contested, true);
    assert.equal(s?.sides.length, 2);
  });

  test("the user's later word stands over the message", () => {
    const s = settle(own(), [
      moved({ saidAt: '2026-12-07T08:00:00.000Z' }),
      claim({
        slot: 'event.start',
        subject: 'event:e1',
        value: at('2026-12-10T09:00:00.000Z'),
        source: 'you',
        saidAt: '2026-12-07T20:00:00.000Z'
      })
    ]).slots['event.start'];
    assert.deepEqual(s?.value, at('2026-12-10T09:00:00.000Z'));
  });
});

describe('"Which is right?" answered with the side the user already holds', () => {
  // An invented plan: dinner with a friend agreed for 6 PM, then the list row moved to 3 PM.
  const due = (iso: string) => ({ due: { at: iso } });
  const SIX = '2026-12-05T18:00:00.000Z';
  const THREE = '2026-12-05T15:00:00.000Z';
  const plan = (): Base => ({
    subject: 'item:k-dinner',
    slots: {
      'item.status': { value: { status: 'open' }, by: 'record' },
      'item.due': { value: due(THREE), by: 'record' }
    },
    parties: { agreed: ['you', 'person:e:p-friend'] }
  });
  const said = (value: JsonValue, saidAt: string, over: JsonValue, bound: Claim['bound']) =>
    claim({
      slot: 'item.due',
      subject: 'item:k-dinner',
      value,
      over,
      source: 'you',
      saidAt,
      bound
    });
  const reply = () => said(due(SIX), '2026-11-28T18:03:00.000Z', due(SIX), 'sure');

  test('before any press the row moving reopens the slot with both sides', () => {
    const s = settle(plan(), [reply()]).slots['item.due'];
    assert.equal(s?.contested, true);
    assert.equal(s?.sides.length, 2);
  });

  test('pressing the 6 PM side settles it at 6 PM', () => {
    const press = said(due(SIX), '2026-12-03T21:10:45.000Z', due(THREE), 'exact');
    const s = settle(plan(), [reply(), press]).slots['item.due'];
    assert.equal(s?.contested, false);
    assert.deepEqual(s?.value, due(SIX));
    assert.equal(s?.by?.claim, press.id);
  });

  test('pressing the 3 PM side settles it at 3 PM', () => {
    const press = said(due(THREE), '2026-12-03T21:12:00.000Z', due(THREE), 'exact');
    const s = settle(plan(), [reply(), press]).slots['item.due'];
    assert.equal(s?.contested, false);
    assert.deepEqual(s?.value, due(THREE));
  });

  test('an unsure word that agrees answers nothing', () => {
    const maybe = said(due(SIX), '2026-12-03T21:10:45.000Z', due(THREE), 'unsure');
    const s = settle(plan(), [reply(), maybe]).slots['item.due'];
    assert.equal(s?.contested, true);
  });
});
