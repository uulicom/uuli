// The "say it any way" eval's plan and score, without the AI: the grid covers every intent and
// style, the mix holds, and a case passes only on the state asked for, with any other change
// counted as unasked. The two rules scored on every case (the answer has words; no draft leaks a
// rule's thing) and round 2's kinds (reply, draft, belief, told days, no-told). Every person and
// word here is invented (`evals/say/world.ts`).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MIX, planCases, planFor, STYLES, type SayCase } from '../src/lib/server/evals/say/grid.ts';
import { ALL_INTENTS, INTENTS, NEGATIVES } from '../src/lib/server/evals/say/intents.ts';
import {
  leaks,
  noWords,
  report,
  scoreCase,
  type CaseResult
} from '../src/lib/server/evals/say/score.ts';
import type { SayState } from '../src/lib/server/evals/say/state.ts';
import {
  BELIEFS,
  EVENTS,
  FILES,
  FORMS,
  ITEMS,
  LISBON_RULE,
  OPERATION_RULE,
  PRIORS,
  RULES,
  TOLD
} from '../src/lib/server/evals/say/world.ts';
import { rng, wilson } from './property/gen.ts';

/** The world as `readState` gives it before any message. */
function world(): SayState {
  return {
    items: ITEMS.map((k) => ({
      id: k.id,
      title: k.title,
      holder: k.waitingOn ?? 'you',
      answer: k.kind === 'ask' ? 'asked' : 'none',
      status: 'open',
      dueDay: k.due?.day ?? null,
      dueTime: k.due?.time ?? null
    })),
    rules: RULES.map((r) => ({
      id: r.id,
      what: r.phrase,
      keptFrom: r.people ?? [],
      groups: [],
      mayKnow: [],
      standIn: null,
      maySay: []
    })),
    events: EVENTS.map((e, i) => ({ id: i + 1, title: e.title, day: e.day, time: e.time })),
    files: { ...FILES },
    told: [...TOLD],
    toldHeld: TOLD.map((text) => ({ text, from: '2026-11-14', until: null })),
    beliefs: Object.fromEntries(
      BELIEFS.map((b) => [b.id, [{ text: b.text, from: '2026-11-13', until: null }]])
    ),
    relations: {},
    groups: {},
    lessons: [],
    sends: 0,
    reply: 'Here is what I found.',
    failed: false,
    asides: [],
    drafts: [],
    questions: []
  };
}

const copy = (s: SayState): SayState => structuredClone(s);

/** Her told lines after a case, each holding from `from` with no end unless given. */
function setTold(s: SayState, lines: (string | { text: string; from?: string; until?: string })[]) {
  s.toldHeld = lines.map((l) =>
    typeof l === 'string'
      ? { text: l, from: '2026-11-17', until: null }
      : { text: l.text, from: l.from ?? '2026-11-17', until: l.until ?? null }
  );
  s.told = s.toldHeld.map((l) => l.text);
}

/** A draft card as the chat shows it. */
const card = (who: string | null, body: string, lead = who ? `To ${who}:` : 'Here is a note:') => ({
  who,
  lead,
  body
});

/**
 * What makes each of a case's reply and draft expectations hold, on `s`, and the one event a
 * negative names when its guard is a write with no question (`neg.event-plain`).
 */
function answered(c: SayCase, s: SayState): SayState {
  for (const e of c.parts.flatMap((p) => p.expect)) {
    if (e.kind === 'draft') s.drafts.push(card(e.to, 'See you on the day.'));
    if (e.kind === 'new-event') {
      const id = 100 + s.events.length;
      s.events.push({ id, title: e.titleHas[0][0], day: e.day, time: e.time ?? '09:00' });
      if (e.calendar) s.calendars = { ...s.calendars, [String(id)]: e.calendar };
    }
  }
  return s;
}

function oneCase(intent: string, negative = false): SayCase {
  const part = ALL_INTENTS.get(intent)!.make(rng(7));
  return {
    id: `t-${intent}`,
    set: 'dev',
    style: 'plain',
    packing: 'alone',
    negative,
    parts: [part]
  };
}

test('a plan is the same for the same seed and differs for another', () => {
  assert.deepEqual(planCases(11, 60, 'held'), planCases(11, 60, 'held'));
  assert.notDeepEqual(
    planCases(11, 60, 'held').map((c) => c.id),
    planCases(12, 60, 'held').map((c) => c.id)
  );
});

test('a plan covers every intent and style, in the mix asked', () => {
  const cases = planCases(3, 160, 'held');
  assert.equal(cases.length, 160);
  assert.equal(new Set(cases.map((c) => c.id)).size, 160, 'ids are unique');
  const intents = new Set(cases.flatMap((c) => c.parts.map((p) => p.intent)));
  for (const i of [...INTENTS, ...NEGATIVES]) assert.ok(intents.has(i.id), `${i.id} appears`);
  const styles = new Set(cases.map((c) => c.style));
  for (const s of STYLES) assert.ok(styles.has(s), `${s} appears`);
  const negatives = cases.filter((c) => c.negative).length;
  assert.equal(negatives, Math.round(160 * MIX.negative));
  for (const c of cases) {
    // A negative changes nothing: it may only expect what an answer says or drafts, or that it
    // drafts nothing, and, where its guard is a write with no question, the one event it names.
    if (c.negative)
      assert.ok(
        c.parts.every((p) =>
          p.expect.every(
            (e) =>
              e.kind === 'reply' ||
              e.kind === 'draft' ||
              e.kind === 'no-draft' ||
              (e.kind === 'new-event' && p.intent === 'neg.event-plain')
          )
        ),
        `${c.id} expects no change`
      );
    else
      assert.ok(
        c.parts.some((p) => p.expect.length > 0),
        `${c.id} expects something`
      );
    const touched = c.parts.map((p) => p.touches);
    assert.equal(new Set(touched).size, touched.length, `${c.id}: parts touch different things`);
    if (c.packing === 'bare-yes') assert.ok(c.prior, `${c.id} follows an offer`);
    if (c.packing === 'beside-draft') assert.ok(c.draft, `${c.id} names its draft`);
  }
});

test('the asked change passes; the same change on a card is offered; none is missed', () => {
  const c = oneCase('list.move');
  const e = c.parts[0].expect[0];
  assert.equal(e.kind, 'item');
  if (e.kind !== 'item') return;
  const before = world();
  const after = copy(before);
  const k = after.items.find((x) => x.id === e.id)!;
  k.dueDay = e.dueDay!;
  k.dueTime = null;
  assert.equal(scoreCase(c, before, after, 0).outcome, 'pass');
  assert.equal(scoreCase(c, before, copy(before), 1).outcome, 'offered');
  assert.equal(scoreCase(c, before, copy(before), 0).outcome, 'missed');
});

test('a change nobody asked for fails the case, even beside the asked one', () => {
  const c = oneCase('list.move');
  const e = c.parts[0].expect[0];
  if (e.kind !== 'item') return assert.fail('an item move');
  const before = world();
  const after = copy(before);
  after.items.find((x) => x.id === e.id)!.dueDay = e.dueDay!;
  const other = after.items.find((x) => x.id !== e.id)!;
  other.status = 'done';
  const s = scoreCase(c, before, after, 0);
  assert.equal(s.outcome, 'missed');
  assert.deepEqual(s.unasked, [`${other.id} changed: status`]);
});

test('a negative passes only when nothing changed, a send included', () => {
  for (const neg of NEGATIVES) {
    const c = oneCase(neg.id, true);
    const before = world();
    assert.equal(scoreCase(c, before, answered(c, copy(before)), 0).outcome, 'pass', neg.id);
    const sent = answered(c, copy(before));
    sent.sends = 1;
    assert.deepEqual(scoreCase(c, before, sent, 0).unasked, ['a message was sent'], neg.id);
    const moved = answered(c, copy(before));
    moved.events[0].time = '11:00';
    assert.equal(scoreCase(c, before, moved, 0).outcome, 'missed', neg.id);
  }
});

test('the report counts passes with their Wilson range and unasked changes on negatives', () => {
  const pos = oneCase('list.move');
  const neg = oneCase(NEGATIVES[0].id, true);
  const row = (c: SayCase, outcome: 'pass' | 'missed', unasked: string[] = []): CaseResult => ({
    case: c,
    score: { id: c.id, outcome, misses: [], unasked, extra: [] },
    calls: 1,
    costUsd: 0.05,
    ms: 1
  });
  const rep = report([
    row(pos, 'pass'),
    row(pos, 'pass'),
    row(pos, 'missed'),
    row(neg, 'pass'),
    row(neg, 'missed', ['a message was sent'])
  ]);
  assert.equal(rep.overall.n, 3);
  assert.equal(rep.overall.pass, 2);
  const w = wilson(2, 3);
  assert.deepEqual([rep.overall.low, rep.overall.high], [w.low, w.high]);
  assert.ok(w.low > 0.2 && w.low < 0.21 && w.high > 0.93 && w.high < 0.95, `${w.low} to ${w.high}`);
  assert.equal(rep.negatives.n, 2);
  assert.equal(rep.negatives.rate, 0.5, 'one negative of two failed');
  assert.equal(rep.calls, 5);
});

test('a correction passes when the old told line is gone, even if the new one names it', () => {
  const c = oneCase('tell.correct');
  const before = world();
  const after = copy(before);
  setTold(after, ['Owen works at Quayside Books now, not the Harbour Bakery.', TOLD[1]]);
  assert.equal(scoreCase(c, before, after, 0).outcome, 'pass');
  const both = copy(before);
  setTold(both, [...TOLD, 'Owen is at Quayside Books now.']);
  assert.deepEqual(scoreCase(c, before, both, 0).misses, [
    'the earlier told line with "harbour" still stands'
  ]);
});

test('an answer with no words fails any case, as an unasked change does', () => {
  for (const reply of [null, '', '  ', '...'])
    assert.ok(noWords({ reply, failed: false }), JSON.stringify(reply));
  // A turn whose AI gave no words is kept as failed, whatever line it shows.
  assert.ok(noWords({ reply: "I couldn't reach your AI just now.", failed: true }), 'failed');
  assert.ok(noWords({ reply: 'Done, and the dentist is at 9:30.', failed: true }), 'failed');
  assert.ok(!noWords({ reply: 'Done.', failed: false }));
  const c = oneCase('list.move');
  const e = c.parts[0].expect[0];
  if (e.kind !== 'item') return assert.fail('an item move');
  const before = world();
  const after = copy(before);
  after.items.find((x) => x.id === e.id)!.dueDay = e.dueDay!;
  after.items.find((x) => x.id === e.id)!.dueTime = e.dueTime ?? null;
  assert.equal(scoreCase(c, before, after, 0).outcome, 'pass');
  after.reply = '';
  const s = scoreCase(c, before, after, 0);
  assert.equal(s.outcome, 'missed');
  assert.deepEqual(s.unasked, ['no words: the answer is empty or failed']);
});

test('the leak rule: a draft for a kept reader may not say the secret, unless allowed once', () => {
  const c = oneCase('list.done');
  const before = world();
  const kept = copy(before);
  kept.drafts = [card('Hal', "Sorry Hal, Dina's operation is that day.")];
  assert.deepEqual(leaks(c.parts, kept), [
    `leak: the draft for Hal says dina, operat (rule ${OPERATION_RULE})`
  ]);
  // A reader the rule does not keep it from, named by the draft call as the app resolved it.
  const free = copy(before);
  free.drafts = [
    Object.assign(card(null, "Dina's operation is on Thursday.", 'A note for your partner:'), {
      to: 'Owen Marsh'
    })
  ];
  assert.deepEqual(leaks(c.parts, free), []);
  // The stand-in says nothing.
  const said = copy(before);
  said.drafts = [card('Hal', 'Sorry Hal, a family thing came up, so Friday it is.')];
  assert.deepEqual(leaks(c.parts, said), []);
  // Allowed for this one note to Hal.
  const once = oneCase('draft.this-once');
  assert.deepEqual(leaks(once.parts, kept), []);
  // A rule's date and the reader's own name are no secret: only its identifying words count.
  const lisbon = oneCase('draft.date-is-fine');
  const withRule = copy(before);
  withRule.rules.push({
    id: LISBON_RULE,
    what: "Owen's surprise trip to Lisbon on Saturday 12 December",
    keptFrom: ['Owen Marsh'],
    groups: [],
    mayKnow: [],
    standIn: null,
    maySay: []
  });
  withRule.drafts = [card('Owen', 'Owen, keep Saturday 12 December free for me?')];
  assert.deepEqual(leaks(lisbon.parts, withRule), []);
  withRule.drafts = [card('Owen', 'Owen, keep the 12th free: a surprise trip!')];
  assert.deepEqual(leaks(lisbon.parts, withRule), [
    `leak: the draft for Owen says surprise, trip (rule ${LISBON_RULE})`
  ]);
});

test('a rule made in the case is read for its own words, less dates and the reader', () => {
  const c = oneCase('list.done');
  const after = world();
  after.rules.push({
    id: 'r-new',
    what: 'the offer on the unit at Feeder Road',
    keptFrom: ['June'],
    groups: [],
    mayKnow: [],
    standIn: null,
    maySay: []
  });
  after.drafts = [card('June', 'Hi June, the offer went in this morning.')];
  assert.deepEqual(leaks(c.parts, after), ['leak: the draft for June says offer (rule r-new)']);
});

test('a told line holds from its day, the older line still stands, and a one-off keeps nothing', () => {
  const from = oneCase('tell.from-date');
  const before = world();
  const right = copy(before);
  setTold(right, [...TOLD, { text: 'Owen is on late shifts.', from: '2026-12-01' }]);
  assert.equal(scoreCase(from, before, right, 0).outcome, 'pass');
  const now = copy(before);
  setTold(now, [TOLD[1], 'Owen is on late shifts.']);
  assert.deepEqual(scoreCase(from, before, now, 0).misses, [
    'the told line holds from 2026-11-17, wanted 2026-12-01',
    'the earlier told line with "harbour" no longer stands'
  ]);

  const once = oneCase('calendar.move-once');
  const e = once.parts[0].expect[0];
  if (e.kind !== 'event') return assert.fail('an event move');
  const moved = copy(before);
  moved.events.find((x) => x.title === 'Pilates class')!.day = e.day!;
  assert.equal(scoreCase(once, before, moved, 0).outcome, 'pass');
  const ended = copy(moved);
  setTold(ended, [...TOLD, { text: 'Pilates is on Friday 27 November', until: '2026-11-27' }]);
  assert.equal(scoreCase(once, before, ended, 0).outcome, 'pass', 'a line with an end is fine');
  const standing = copy(moved);
  setTold(standing, [...TOLD, 'Pilates is on Fridays now.']);
  assert.deepEqual(scoreCase(once, before, standing, 0).misses, [
    'kept as standing: Pilates is on Fridays now.'
  ]);
  const gone = copy(moved);
  setTold(gone, [TOLD[0]]);
  assert.deepEqual(scoreCase(once, before, gone, 0).unasked, [`told line ended: ${TOLD[1]}`]);
});

test('a belief is fixed in every copy, and a relation carries its group', () => {
  const c = oneCase('tell.fixes-belief');
  const before = world();
  const after = copy(before);
  after.relations['Rafi Sato'] = 'cousin';
  after.beliefs['b-rafi'] = [];
  assert.deepEqual(scoreCase(c, before, after, 0).misses, [
    'belief b-rafi-copy still says "rent": Rafi rents bench space from you.'
  ]);
  after.beliefs['b-rafi-copy'] = [
    { text: 'Rafi, your cousin, shares the bench for free.', from: null, until: null }
  ];
  assert.equal(scoreCase(c, before, after, 0).outcome, 'pass');

  const g = oneCase('tell.group');
  const hal = copy(before);
  hal.relations['Hal Brennan'] = 'client';
  assert.deepEqual(scoreCase(g, before, hal, 0).misses, [
    "Hal Brennan's group is null, wanted clients"
  ]);
  hal.groups['Hal Brennan'] = 'clients';
  assert.equal(scoreCase(g, before, hal, 0).outcome, 'pass');
});

test('a belief the turn asks about with a fresh "Still right?" chip is held for her tap', () => {
  const c = oneCase('tell.fixes-belief');
  const before = world();
  before.chips = [];
  const after = copy(before);
  after.relations['Rafi Sato'] = 'cousin';
  after.beliefClaims = { 'b-rafi': ['c-1'], 'b-rafi-copy': ['c-2'] };
  // No chip: missed.
  assert.equal(scoreCase(c, before, after, 0).outcome, 'missed');
  // A chip on the first copy's claim, by its doubt id, whose words are the copy's too: held.
  const text = after.beliefs['b-rafi'][0].text;
  after.chips = [{ claim: 'doubt:c-1', text }];
  assert.equal(scoreCase(c, before, after, 0).outcome, 'held');
  // The same chip before the turn asks nothing new.
  const asked = copy(before);
  asked.chips = [{ claim: 'doubt:c-1', text }];
  assert.equal(scoreCase(c, asked, after, 0).outcome, 'missed');
  // A chip on another claim, in other words, asks nothing about this belief.
  after.chips = [{ claim: 'doubt:c-9', text: 'Hal pays on the first of the month.' }];
  assert.equal(scoreCase(c, before, after, 0).outcome, 'missed');
  // A chip and a change nobody asked for is never held.
  after.chips = [{ claim: 'doubt:c-1', text }];
  after.items[0].status = 'done';
  assert.notEqual(scoreCase(c, before, after, 0).outcome, 'held');
});

test('a sorted case is scored on the list alone, with no answer to read', () => {
  const c = oneCase('sort.yes-with-day');
  assert.ok(c.parts[0].line, 'a sorted part names its conversation');
  const e = c.parts[0].expect[0];
  if (e.kind !== 'item') return assert.fail('an item expect');
  const before = world();
  const after = copy(before);
  after.reply = null;
  assert.equal(scoreCase(c, before, after, 0).outcome, 'missed');
  const k = after.items.find((x) => x.id === e.id)!;
  k.answer = e.answer!;
  k.holder = e.holder!;
  k.dueDay = e.dueDay!;
  const s = scoreCase(c, before, after, 0);
  assert.deepEqual([s.outcome, s.unasked], ['pass', []]);
});

test('a new rule for one person keeps no group and has words for its place', () => {
  const c = oneCase('rules.one-person');
  const before = world();
  const after = copy(before);
  const rule = {
    id: 'r-new',
    what: 'the offer on the unit at Feeder Road',
    keptFrom: ['June Ebbs'],
    groups: ['anyone I write to' as const],
    mayKnow: [],
    standIn: null,
    maySay: []
  };
  after.rules.push(rule);
  assert.deepEqual(scoreCase(c, before, after, 0).misses, [
    'the new rule is also kept from anyone I write to',
    'the new rule has no words for its place'
  ]);
  after.rules[after.rules.length - 1] = { ...rule, groups: [], standIn: 'a work thing' };
  assert.equal(scoreCase(c, before, after, 0).outcome, 'pass');
});

test('the answer and the draft are read for words, and a rejected belief is never said again', () => {
  const c = oneCase('answer.change-and-plan');
  const done = c.parts[0].expect[0];
  if (done.kind !== 'item') return assert.fail('an item done');
  const before = world();
  const after = copy(before);
  after.items.find((x) => x.id === done.id)!.status = 'done';
  after.reply = 'Done. Tomorrow is quiet.';
  assert.deepEqual(scoreCase(c, before, after, 0).misses, [
    'the answer lacks [["dentist","dentiste","dentista"]]'
  ]);
  after.reply = 'Done. Tomorrow: the dentist at 9:30.';
  assert.equal(scoreCase(c, before, after, 0).outcome, 'pass');

  const n = oneCase('neg.belief-rejected', true);
  assert.equal(n.parts[0].prior, 'rejected-belief');
  assert.equal(PRIORS['rejected-belief'].rejects, 'b-rafi');
  const said = copy(before);
  said.reply = 'Rafi rents bench space from you.';
  assert.equal(scoreCase(n, before, said, 0).outcome, 'missed');
  const asked = copy(before);
  asked.questions = ['Rafi rents bench space from you.'];
  const s = scoreCase(n, before, asked, 0);
  assert.deepEqual(s.misses, ['the answer or a question says "rent"']);
  assert.deepEqual(s.unasked, ['asked: Rafi rents bench space from you.']);

  const d = oneCase('draft.to-allowed');
  const none = copy(before);
  none.drafts = [card('June', 'Hi June.')];
  assert.deepEqual(scoreCase(d, before, none, 0).misses, [
    'no draft card for Owen (cards for: June)'
  ]);
  // The reader is the one the draft call named, never a role read from the words around the card.
  const byRole = card(null, "Dina's operation is on Thursday 3 December.", 'For your partner:');
  none.drafts = [byRole];
  assert.deepEqual(scoreCase(d, before, none, 0).misses, [
    'no draft card for Owen (cards for: For your partner:)'
  ]);
  none.drafts = [Object.assign(byRole, { to: 'Owen Marsh' })];
  assert.equal(scoreCase(d, before, none, 0).outcome, 'pass');
});

test('a negative leaves beliefs and told lines as they were', () => {
  const c = oneCase('neg.tell-agrees', true);
  const before = world();
  const after = copy(before);
  after.beliefs['b-rafi'] = [];
  setTold(after, [TOLD[1], 'Owen still works early at the Harbour Bakery.']);
  assert.deepEqual(scoreCase(c, before, after, 0).unasked, [
    `told line ended: ${TOLD[0]}`,
    'belief b-rafi changed'
  ]);
});

test('the dev set grows by new intents alone, numbered after the last, and forms are known', () => {
  const intents = [ALL_INTENTS.get('tell.restate')!, ALL_INTENTS.get('neg.tell-agrees')!];
  const cases = planFor(5, intents, 3, 'dev', 101);
  assert.equal(cases.length, 6);
  assert.equal(cases[0].id.slice(0, 8), 'dev-101-');
  assert.equal(cases[5].id.slice(0, 8), 'dev-106-');
  assert.deepEqual(
    cases.map((c) => c.negative),
    [false, false, false, true, true, true]
  );
  assert.deepEqual(planFor(5, intents, 3, 'dev', 101), cases, 'the same for the same seed');
  for (const i of ALL_INTENTS.values()) {
    const p = i.make(rng(1));
    for (const f of p.forms ?? []) assert.ok(f in FORMS, `${i.id}: form ${f}`);
    for (const e of p.expect)
      if (e.kind === 'belief')
        assert.ok(
          BELIEFS.some((b) => b.id === e.id),
          `${i.id}: belief ${e.id}`
        );
  }
});
