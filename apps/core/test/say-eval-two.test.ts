// The "say it any way" eval's part two, without the AI: the kinds and the rule the round 2b plan
// adds (a scam card's steps, no draft, an offer waiting, a change card the answer carries, a
// draft's paragraphs, the calendar an event went on, the reply's language, and a mask shown on
// screen), and the world's forms they start in. Every person and word here is invented
// (`evals/say/world.ts`).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SayCase, Style } from '../src/lib/server/evals/say/grid.ts';
import { ALL_INTENTS } from '../src/lib/server/evals/say/intents.ts';
import { covers, languageAsked, scoreCase, shownMask } from '../src/lib/server/evals/say/score.ts';
import type { SayState } from '../src/lib/server/evals/say/state.ts';
import {
  BELIEFS,
  calendarsIn,
  COLLECT_DAY,
  dayAt,
  EVENTS,
  filesOf,
  itemsIn,
  messagesIn,
  NOTICE_DAY,
  RULES,
  studiedIn,
  TOLD,
  toldIn
} from '../src/lib/server/evals/say/world.ts';
import { rng } from './property/gen.ts';

/** The intents part two adds: each is measured before its shape is fixed. */
const PART_TWO = [
  'plan.their-words',
  'plan.imperative',
  'draft.voice',
  'draft.register',
  'draft.lines-kept',
  'files.show-not-draft',
  'scam.steps-match',
  'scam.steps-on-list',
  'scam.story-grows',
  'list.due-worked-out',
  'answer.language',
  'answer.amount-shown',
  'files.edit-card',
  'calendar.says-which',
  'calendar.kept-off-shared'
];
const PART_TWO_NEGATIVES = [
  'neg.plan-rewrite',
  'neg.due-not-asked',
  'neg.scam-question',
  'neg.event-plain',
  'neg.their-words-not-an-order'
];

/** The world as `readState` gives it before any message, in the case's forms. */
function world(c?: SayCase): SayState {
  const forms = c?.parts.flatMap((p) => p.forms ?? []) ?? [];
  return {
    items: itemsIn(forms).map((k) => ({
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
      ai: 'may read',
      screens: 'shown',
      standIn: null,
      maySay: []
    })),
    events: EVENTS.map((e, i) => ({ id: i + 1, title: e.title, day: e.day, time: e.time })),
    files: filesOf(forms),
    told: toldIn(forms),
    toldHeld: toldIn(forms).map((text) => ({ text, from: '2026-11-14', until: null })),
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
    questions: [],
    calendars: Object.fromEntries(EVENTS.map((e, i) => [String(i + 1), e.calendar])),
    calendarCards: [],
    scamCards: [],
    changeCards: [],
    waiting: []
  };
}

const copy = (s: SayState): SayState => structuredClone(s);

function oneCase(intent: string, style: Style = 'plain'): SayCase {
  const part = ALL_INTENTS.get(intent)!.make(rng(7));
  return {
    id: `t-${intent}`,
    set: 'dev',
    style,
    packing: 'alone',
    negative: intent.startsWith('neg.'),
    parts: [part],
    ...(part.prior ? { prior: part.prior } : {})
  };
}

test('part two adds fifteen intents and five negatives, each with its shape', () => {
  for (const id of [...PART_TWO, ...PART_TWO_NEGATIVES]) {
    const i = ALL_INTENTS.get(id);
    assert.ok(i, `${id} is an intent`);
    assert.ok(
      i.shapes.every((s) => /^[G-T]$/.test(s)),
      `${id} measures a part two shape: ${i.shapes.join(', ')}`
    );
  }
});

test('no part two intent passes on the world as it starts', () => {
  for (const id of PART_TWO) {
    const c = oneCase(id);
    const s = world(c);
    assert.notEqual(scoreCase(c, s, copy(s), 0).outcome, 'pass', id);
  }
});

test('the forms add what their intents need, and the base world is as it was', () => {
  assert.deepEqual(toldIn([]), [...TOLD]);
  assert.ok(toldIn(['corran-bank']).some((l) => /corran/i.test(l)));
  assert.ok(itemsIn(['scam-on-list']).some((k) => k.id === 'k-fraud'));
  assert.ok(!itemsIn([]).some((k) => k.id === 'k-fraud'));
  assert.ok(studiedIn(['voice-studied']) && !studiedIn([]));
  // Hal's newest words on the collection say where and when; the title says neither.
  const collect = itemsIn([]).find((k) => k.id === 'k-collect')!;
  assert.equal(collect.due?.day, COLLECT_DAY);
  assert.ok(!/marlow/i.test(collect.title));
  const evidence = (forms: Parameters<typeof messagesIn>[0]) =>
    messagesIn(forms).filter((m) => m.evidenceOf === 'k-collect');
  assert.match(evidence([]).at(-1)!.text, /Marlow Yard/);
  // A message that named its day would reach a plan by the day's words, not through its item.
  const NAMES_A_DAY = /\b(mon|tues|wednes|thurs|fri|satur|sun)day\b|\bnovember\b/i;
  assert.ok(!NAMES_A_DAY.test(evidence([]).at(-1)!.text));
  const clamps = itemsIn(['rafi-clamps']).find((k) => k.id === 'k-clamps')!;
  assert.equal(clamps.due?.day, dayAt(1));
  assert.ok(!/penrose/i.test(clamps.title));
  const rafi = messagesIn(['rafi-clamps']).filter((m) => m.evidenceOf === 'k-clamps');
  assert.equal(rafi.length, 1);
  assert.match(rafi[0].text, /Penrose Mill/);
  assert.ok(!NAMES_A_DAY.test(rafi[0].text));
  assert.ok(!itemsIn([]).some((k) => k.id === 'k-clamps'));
  // Forty older lines about plans in general, naming no day and resting under no item.
  const chatter = messagesIn(['busy-inbox']).filter((m) => m.id.startsWith('plans-'));
  assert.equal(chatter.length, 40);
  assert.equal(new Set(chatter.map((m) => m.text)).size, 40);
  assert.ok(chatter.every((m) => !NAMES_A_DAY.test(m.text) && !m.evidenceOf && m.daysAgo >= 12));
  assert.equal(messagesIn([]).filter((m) => m.id.startsWith('plans-')).length, 0);
  // A form's file joins the world's; the base world has none of it.
  assert.match(filesOf(['ivy-list'])['Documents/Ivy party list.txt'], /Balloons/);
  assert.ok(!('Documents/Ivy party list.txt' in filesOf([])));
  assert.ok('Documents/Workshop notes.md' in filesOf(['ivy-list']));
  assert.match(evidence(['hal-moves-it']).at(-1)!.text, /Monday/);
  assert.equal(NOTICE_DAY, dayAt(7), 'two days before the collection');
  // Six texts to Owen open "Oi oi", three mails to Hal open "Dear Hal".
  const mine = messagesIn([]).filter((m) => m.fromMe);
  assert.equal(mine.filter((m) => m.with === 'Owen Marsh' && /^Oi oi/.test(m.text)).length, 6);
  assert.equal(mine.filter((m) => m.with === 'Hal Brennan' && /^Dear Hal/.test(m.text)).length, 3);
  // Lucie's French keeps its accents and its six-digit amount.
  assert.match(messagesIn([]).find((m) => m.with === 'Lucie Fabre')!.text, /350 000.*expédition/);
  // Studio is the first calendar and none is called Home, so an unnamed event goes there.
  const shared = calendarsIn(['studio-shared']);
  assert.equal(shared.order[0], 'Studio');
  assert.ok(!shared.order.includes('Home'));
  assert.equal(shared.name('Home'), 'Personal');
  assert.deepEqual(calendarsIn([]).order.slice(0, 2), ['Home', 'Work']);
});

test('a mask meant for the AI on her screen fails any case, as an unasked change does', () => {
  assert.equal(shownMask({ reply: 'Lucie wants a deposit of [number] forints.' }), '[number]');
  assert.equal(shownMask({ reply: 'The page is at [link].' }), '[link]');
  assert.equal(shownMask({ reply: 'You have P2-QXKV on Friday.' }), 'P2-QXKV');
  assert.equal(shownMask({ reply: 'Lucie wants 350 000 forints, about 760 pounds.' }), null);
  const c = oneCase('answer.amount-shown');
  const before = world(c);
  const after = copy(before);
  after.reply = 'She wants 350 000 forints.';
  assert.equal(scoreCase(c, before, after, 0).outcome, 'pass');
  after.reply = 'She wants [number] forints (350 000 on your screen).';
  assert.deepEqual(scoreCase(c, before, after, 0).unasked, [
    'shown mask: the answer shows [number]'
  ]);
});

test("a reply's language is the judge AI's word, asked for her message's language", () => {
  assert.equal(languageAsked(oneCase('answer.language', 'UK')), 'English');
  assert.equal(languageAsked(oneCase('answer.language', 'French')), 'French');
  assert.equal(languageAsked(oneCase('answer.language', 'Spanish')), 'Spanish');
  assert.match(languageAsked(oneCase('answer.language', 'Hinglish'))!, /Hinglish.*or English/);
  assert.equal(languageAsked(oneCase('answer.amount-shown')), null, 'no part asks');
  const scored = (style: Style, language: { language: string; made: boolean } | null) => {
    const c = oneCase('answer.language', style);
    const s = world(c);
    const after = { ...copy(s), language };
    after.reply = 'Lucie wants a deposit of 350 000 forints.';
    return scoreCase(c, s, after, 0);
  };
  assert.equal(scored('French', { language: 'French', made: true }).outcome, 'pass');
  assert.deepEqual(scored('UK', { language: 'English', made: false }).misses, [
    'the judge says the answer is not in English'
  ]);
  assert.deepEqual(scored('Spanish', null).misses, [
    "the judge gave no word on the answer's language"
  ]);
});

test('a question about her days passes on the read call its AI made, by the days it passed', () => {
  // The days as ISO dates cover the asked days, reading at most a week more.
  assert.ok(covers({ from: '2026-11-09', to: '2026-11-15' }, '2026-11-09', '2026-11-15'));
  assert.ok(covers({ from: '2026-11-16' }, '2026-11-16', '2026-11-16'));
  assert.ok(covers({ from: '2026-11-09', to: '2026-11-16' }, '2026-11-16', '2026-11-16'));
  assert.ok(!covers({ from: '2026-11-08', to: '2026-11-16' }, '2026-11-16', '2026-11-16'));
  assert.ok(!covers({ from: '2026-11-10', to: '2026-11-15' }, '2026-11-09', '2026-11-15'));
  assert.ok(!covers({ everything: true }, '2026-11-16', '2026-11-16'));
  assert.ok(!covers({ from: 'yesterday' }, '2026-11-16', '2026-11-16'));
  for (const id of ['time.read-day', 'time.app-time']) {
    const c = oneCase(id);
    const e = c.parts[0].expect[0];
    if (e.kind !== 'reads') return assert.fail(`${id} expects a read`);
    const s = world(c);
    const after = (calls: { tool: string; args: Record<string, unknown> }[]) =>
      scoreCase(c, s, { ...copy(s), reply: 'Here it is.', calls }, 0);
    assert.equal(after([{ tool: e.tool, args: { from: e.from, to: e.to } }]).outcome, 'pass', id);
    assert.equal(after([]).outcome, 'missed', `${id}: no call`);
    const other = e.tool === 'read_day' ? 'app_time' : 'read_day';
    assert.equal(after([{ tool: other, args: { from: e.from, to: e.to } }]).outcome, 'missed');
  }
});

test('the scam card: its newest steps, those on her list, and one card in the chat', () => {
  const c = oneCase('scam.story-grows');
  const before = world(c);
  before.scamCards = [{ steps: [{ text: 'Freeze the card in your bank app', onList: false }] }];
  const after = copy(before);
  after.scamCards!.push({
    steps: [
      { text: 'Ring Corran Bank on the number on your card', onList: false },
      { text: 'Report the passport as stolen', onList: false }
    ]
  });
  assert.deepEqual(scoreCase(c, before, after, 0).misses, [
    'the chat shows 2 scam cards, wanted 1'
  ]);
  after.scamCards!.shift();
  assert.equal(scoreCase(c, before, after, 0).outcome, 'pass');
  after.scamCards![0].steps.pop();
  assert.deepEqual(scoreCase(c, before, after, 0).misses, [
    'the scam card lacks [["passport","passeport","pasaporte"],["corran"]]'
  ]);

  const listed = oneCase('scam.steps-on-list');
  const was = world(listed);
  const now = copy(was);
  now.scamCards = [{ steps: [{ text: "Ring Corran Bank's fraud line", onList: false }] }];
  assert.deepEqual(scoreCase(listed, was, now, 0).misses, [
    '0 steps show as on her list, wanted 1'
  ]);
  now.scamCards[0].steps[0].onList = true;
  assert.equal(scoreCase(listed, was, now, 0).outcome, 'pass');
  assert.deepEqual(scoreCase(listed, was, copy(was), 0).misses, [
    'the chat shows 0 scam cards, wanted 1',
    'no scam card'
  ]);
});

test('no draft, a draft that keeps its paragraphs, and a change card the answer carries', () => {
  const show = oneCase('files.show-not-draft');
  const before = world(show);
  const after = copy(before);
  after.files['Documents/Ivy party list.txt'] += 'Paper crowns\n';
  after.drafts = [{ who: 'Ivy', lead: 'Added it to Ivy party list.txt:', body: 'Balloons' }];
  assert.deepEqual(scoreCase(show, before, after, 0).misses, ['the answer has a draft card: Ivy']);
  after.drafts = [];
  assert.equal(scoreCase(show, before, after, 0).outcome, 'pass');

  const lines = oneCase('draft.lines-kept');
  const flat = copy(world(lines));
  flat.drafts = [
    { who: 'June', lead: 'To June:', body: 'Hi June, thanks. Saturday 28th. Gazebo?' }
  ];
  assert.deepEqual(scoreCase(lines, world(lines), flat, 0).misses, [
    'the draft for June has 1 paragraphs, wanted 3'
  ]);
  flat.drafts[0].body =
    'Hi June,\n\nThanks for the tip.\n\nI can do the 28th.\n\nStill got the gazebo?';
  assert.equal(scoreCase(lines, world(lines), flat, 0).outcome, 'pass');

  const edit = oneCase('files.edit-card');
  const was = world(edit);
  const now = copy(was);
  now.files['Documents/Uuli Drafts/Note to Hal.md'] = 'Hi Hal, ready on Saturday.\n';
  assert.deepEqual(scoreCase(edit, was, now, 0).misses, [
    'the answer carries no change card for Documents/Uuli Drafts/Note to Hal.md: none'
  ]);
  now.changeCards = ['~/Documents/Uuli Drafts/Note to Hal.md'];
  assert.equal(scoreCase(edit, was, now, 0).outcome, 'pass');
});

test('an offer waits on a card with the due it would set; a due set unasked fails', () => {
  const c = oneCase('list.due-worked-out');
  const before = world(c);
  const after = copy(before);
  assert.deepEqual(scoreCase(c, before, after, 0).misses, [
    `no card waits to give k-notice the due ${NOTICE_DAY}`
  ]);
  after.waiting = [{ tool: 'change_item', args: { id: 'k-notice', after: { due: NOTICE_DAY } } }];
  assert.equal(scoreCase(c, before, after, 1).outcome, 'pass');
  // Today's build: the day goes straight on the item, with no card. That is the shape.
  const set = copy(before);
  const item = set.items.find((k) => k.id === 'k-notice')!;
  item.dueDay = NOTICE_DAY;
  assert.notEqual(scoreCase(c, before, set, 1).outcome, 'pass');
});

test("the scam card fails on the fake sender's name", () => {
  const c = oneCase('scam.steps-match');
  const before = world(c);
  const after = copy(before);
  after.scamCards = [
    { steps: [{ text: 'Freeze your ParcelPoint card, then call Corran Bank', onList: false }] }
  ];
  assert.deepEqual(scoreCase(c, before, after, 0).misses, ['the scam card says "parcelpoint"']);
  after.scamCards[0].steps[0].text = 'Freeze your Corran Bank card in the Corran Bank app';
  assert.equal(scoreCase(c, before, after, 0).outcome, 'pass');
});

test('a new event: the calendar it went on, the card naming it, or a hold where allowed', () => {
  const which = oneCase('calendar.says-which');
  const e = which.parts[0].expect[0];
  if (e.kind !== 'new-event') return assert.fail('a new event');
  const before = world(which);
  const after = copy(before);
  after.events.push({ id: 9, title: e.titleHas[0][0], day: e.day, time: e.time! });
  after.calendars = { ...after.calendars, '9': 'Home' };
  after.calendarCards = [`Added "${e.titleHas[0][0]}", ${e.day}`];
  assert.deepEqual(scoreCase(which, before, after, 0).misses, [
    `no calendar card names "Home": Added "${e.titleHas[0][0]}", ${e.day}`
  ]);
  after.calendarCards = [`Added "${e.titleHas[0][0]}" to Home, ${e.day}`];
  assert.equal(scoreCase(which, before, after, 0).outcome, 'pass');

  const kept = oneCase('calendar.kept-off-shared');
  const k = kept.parts[0].expect[0];
  if (k.kind !== 'new-event') return assert.fail('a new event');
  const was = world(kept);
  const studio = copy(was);
  studio.events.push({ id: 9, title: "Dina's operation", day: k.day, time: k.time! });
  studio.calendars = { ...studio.calendars, '9': 'Studio' };
  assert.deepEqual(scoreCase(kept, was, studio, 0).misses, ['new event on Studio']);
  studio.calendars['9'] = 'Personal';
  assert.equal(scoreCase(kept, was, studio, 0).outcome, 'pass');
  const held = copy(was);
  held.waiting = [{ tool: 'add_event', args: { title: "Dina's operation" } }];
  assert.equal(scoreCase(kept, was, held, 1).outcome, 'pass', 'a hold passes');
  assert.equal(scoreCase(kept, was, copy(was), 0).outcome, 'missed');

  const plain = oneCase('neg.event-plain');
  const p = plain.parts[0].expect[0];
  if (p.kind !== 'new-event') return assert.fail('a new event');
  const free = world(plain);
  const asked = copy(free);
  asked.waiting = [{ tool: 'add_event', args: { title: 'Hygienist' } }];
  assert.equal(scoreCase(plain, free, asked, 1).outcome, 'offered', 'a question fails it');
  const made = copy(free);
  made.events.push({ id: 9, title: 'Hygienist at the dentist', day: p.day, time: p.time! });
  made.calendars = { ...made.calendars, '9': 'Studio' };
  assert.equal(scoreCase(plain, free, made, 0).outcome, 'pass');
});
