// The picture of the person: how each care, told claim and lesson stands, who hears which line and
// how it reads, which time a line keeps, what the order gets, how a person is named, and what
// every reader sends of it. Tables 1 to 6 are pure; one throwaway memory
// backs the read and table 7, the readers.
import assert from 'node:assert/strict';
import { claimFor, seedBeliefs, type SeedLine } from './claims-seed.ts';
import { after, test } from 'node:test';
import type { Claim } from '@uuli/contract';
import type { Care } from '../src/lib/server/cares/store.ts';
import type { Lesson } from '../src/lib/server/lessons/index.ts';
import type { Hears, PictureLine, Standing } from '../src/lib/server/picture/types.ts';
import { useThrowawayHome } from './home.ts';
import { call } from './mcp-call.ts';

useThrowawayHome('picture');

const {
  HEARD,
  careLine,
  claimLine,
  lessonLine,
  linesFor,
  nameOut,
  orderInputs,
  touches,
  voiceRules,
  windowOf
} = await import('../src/lib/server/picture/effects.ts');
const { readPicture } = await import('../src/lib/server/picture/index.ts');
const { GUESS_MARK } = await import('../src/lib/server/picture/guess.ts');

const AT = '2026-11-25T12:00:00.000Z';

const care = (over: Partial<Care>): Care => ({
  id: 'people:quick:sam',
  area: 'people',
  statement: 'You answer Sam Rivera within minutes',
  question: 'Should messages from Sam Rivera always reach you?',
  who: 'Sam Rivera',
  evidence: [],
  score: 92,
  status: 'inferred',
  answer: null,
  your_words: null,
  skips: 0,
  ask_after: null,
  by: 'rules',
  found: AT,
  updated: AT,
  answered: null,
  every_days: null,
  last_done: null,
  last_seen: null,
  rest_until: null,
  ...over
});

const belief = (over: Partial<SeedLine>): SeedLine => ({
  id: 'b:veg',
  statement: "You're vegetarian",
  about: [],
  kind: 'fact',
  confidence: 'high',
  status: 'heard',
  evidence: [],
  since: AT,
  lastConfirmed: AT,
  receipts: [],
  by: 'you',
  ...over
});

/** A told claim as the truth layer holds it: the user's own unless `source` says a chat learned it. */
const told = (over: Partial<Claim>): Claim => ({
  id: 'c:veg',
  subject: 'self',
  about: [],
  slot: null,
  value: null,
  text: "You're vegetarian",
  words: null,
  wordsBy: null,
  source: 'you',
  origin: null,
  force: 'settles',
  bound: 'sure',
  status: 'standing',
  saidAt: AT,
  validFrom: null,
  validTo: null,
  over: null,
  question: null,
  confidence: null,
  evidence: [],
  receipts: [],
  seq: 1,
  ...over
});
/** The source a chat's learned lines are written as. */
const LEARNED = 'uuli.chat';
/** A learned line the user made their own with "That's me". */
const madeMine = (over: Partial<Claim>) =>
  told({ receipts: [{ source: 'chat', detail: 'learned' }], ...over });

const lesson = (over: Partial<Lesson>): Lesson => ({
  id: 'l:1',
  kind: 'voice',
  key: 'voice:short:marco',
  text: 'Replies to Marco stay short',
  why: 'You cut a draft to Marco.',
  effect: { voice: 'Replies to Marco: as short as possible.', who: 'Marco' },
  count: 1,
  status: 'active',
  at: AT,
  undone_at: null,
  ...over
});

/** A care the user typed: theirs, in their words. */
const typed = (words: string, id = 'you:1') =>
  care({
    id,
    area: 'time',
    statement: words,
    your_words: words,
    who: null,
    by: 'you',
    status: 'confirmed',
    answer: 'yes',
    score: 100
  });

const picture = (...lines: (PictureLine | null)[]) => ({
  lines: lines.filter((l): l is PictureLine => l !== null)
});

test('each kind of care, belief and lesson stands as its own row says, and a reaction taken back gives no line', () => {
  const rows: { row: string; line: PictureLine | null; expected: [Standing, string] | null }[] = [
    { row: 'care inferred at 49', line: careLine(care({ score: 49 })), expected: null },
    { row: 'care inferred at 70', line: careLine(care({ score: 70 })), expected: null },
    { row: 'care inferred at 92', line: careLine(care({ score: 92 })), expected: ['sure', 'care'] },
    {
      row: 'care confirmed',
      line: careLine(care({ score: 70, status: 'confirmed', answer: 'yes' })),
      expected: ['confirmed', 'care']
    },
    {
      row: 'care most days',
      line: careLine(care({ score: 70, status: 'confirmed', answer: 'most' })),
      expected: ['confirmed', 'care']
    },
    {
      row: 'care adjusted',
      line: careLine(care({ score: 70, status: 'adjusted', your_words: 'I answer Sam fast' })),
      expected: ['confirmed', 'care']
    },
    { row: 'care declined', line: careLine(care({ status: 'declined' })), expected: null },
    {
      row: 'care typed',
      line: careLine(typed('Keep my evenings free')),
      expected: ['said', 'care']
    },
    {
      row: 'preference',
      line: careLine(care({ id: 'you-said:value:x', by: 'questions', who: null, score: 88 })),
      expected: ['said', 'preference']
    },
    {
      row: 'preference adjusted',
      line: careLine(
        care({ id: 'you-said:value:x', by: 'questions', who: null, status: 'adjusted' })
      ),
      expected: ['confirmed', 'preference']
    },
    { row: 'own claim', line: claimLine(told({}), LEARNED), expected: ['said', 'told'] },
    {
      row: 'learned heard',
      line: claimLine(told({ source: LEARNED }), LEARNED),
      expected: ['heard', 'learned']
    },
    {
      row: "learned, made the user's own",
      line: claimLine(madeMine({}), LEARNED),
      expected: ['confirmed', 'learned']
    },
    { row: 'voice lesson', line: lessonLine(lesson({})), expected: ['sure', 'lesson'] },
    {
      row: 'order lesson',
      line: lessonLine(lesson({ kind: 'order', effect: { who: 'Nora', boost: 0.15 } })),
      expected: ['sure', 'lesson']
    },
    {
      row: 'close lesson',
      line: lessonLine(lesson({ kind: 'close', effect: { kind: 'support' } })),
      expected: ['sure', 'lesson']
    },
    { row: 'question lesson', line: lessonLine(lesson({ kind: 'question' })), expected: null },
    {
      row: 'reaction lesson, a reaction taken back',
      line: lessonLine(lesson({ kind: 'reaction', effect: { like: 'Lunch at 1?' } })),
      expected: null
    },
    {
      row: 'lesson taken back',
      line: lessonLine(lesson({ status: 'undone', undone_at: AT })),
      expected: null
    }
  ];
  assert.deepEqual(
    rows.map((r) => ({ row: r.row, got: r.line && [r.line.standing, r.line.source] })),
    rows.map((r) => ({ row: r.row, got: r.expected }))
  );
  assert.equal(
    careLine(care({ status: 'confirmed', answer: 'most' }))?.text,
    'You answer Sam Rivera within minutes, most days'
  );
});

test("every standing reaches both audiences, a guess marked, the user said or confirmed in their own words, and a heard quote theirs on Uuli's own prompts", () => {
  const lines: Record<Standing, PictureLine | null> = {
    said: claimLine(told({ id: 'c:said', text: "You're vegetarian" }), LEARNED),
    confirmed: claimLine(madeMine({ id: 'c:confirmed', text: 'You cycle to work' }), LEARNED),
    heard: claimLine(
      told({ id: 'c:heard', source: LEARNED, text: 'You play chess', words: 'I play chess' }),
      LEARNED
    ),
    sure: careLine(
      care({
        id: 'joys:topic:bread',
        area: 'joys',
        who: null,
        statement: 'You make time for Bread',
        score: 92
      })
    )
  };
  const p = picture(...Object.values(lines));
  const expected: Record<
    Hears,
    Record<Standing, { text: string; statement: string; section: string }>
  > = {
    inside: {
      said: { text: "You're vegetarian", statement: "You're vegetarian", section: 'told' },
      confirmed: { text: 'You cycle to work', statement: 'You cycle to work', section: 'told' },
      heard: { text: 'I play chess', statement: 'You play chess', section: 'told' },
      sure: {
        text: `You make time for Bread ${GUESS_MARK}`,
        statement: 'You make time for Bread',
        section: 'cares'
      }
    },
    connected: {
      said: { text: "You're vegetarian", statement: "You're vegetarian", section: 'told' },
      confirmed: { text: 'You cycle to work', statement: 'You cycle to work', section: 'told' },
      heard: { text: `I play chess ${GUESS_MARK}`, statement: 'You play chess', section: 'told' },
      sure: {
        text: `You make time for Bread ${GUESS_MARK}`,
        statement: 'You make time for Bread',
        section: 'cares'
      }
    }
  };
  const seen = (Object.keys(HEARD) as Hears[]).flatMap((hears) => {
    const got = linesFor(p, { hears, speak: null });
    return (Object.keys(lines) as Standing[]).map((standing) => {
      const section = got.told.some((l) => l.standing === standing) ? 'told' : 'cares';
      const l = got[section].find((x) => x.standing === standing);
      return {
        hears,
        standing,
        heard: HEARD[hears].includes(standing),
        line: l && { text: l.text, statement: l.statement, section }
      };
    });
  });
  assert.deepEqual(
    seen,
    (Object.keys(HEARD) as Hears[]).flatMap((hears) =>
      (Object.keys(lines) as Standing[]).map((standing) => ({
        hears,
        standing,
        heard: true,
        line: expected[hears][standing]
      }))
    )
  );
});

test("a heard line in the AI's restatement is marked for both audiences, and its quote only for the connected AI", () => {
  // A learned claim keeps the user's quote as its words only when it says no more than Uuli's
  // line; with none, the line goes in Uuli's restatement.
  const heard = (id: `c:${string}`, words: string | null) =>
    claimLine(told({ id, source: LEARNED, text: 'You play chess', words }), LEARNED);
  const p = picture(heard('c:statement', null), heard('c:quote', 'I play chess'));
  const texts = (hears: Hears) =>
    linesFor(p, { hears, speak: null }).told.map((l) => [l.id, l.text]);
  assert.deepEqual(texts('inside'), [
    ['c:statement', `You play chess ${GUESS_MARK}`],
    ['c:quote', 'I play chess']
  ]);
  assert.deepEqual(texts('connected'), [
    ['c:statement', `You play chess ${GUESS_MARK}`],
    ['c:quote', `I play chess ${GUESS_MARK}`]
  ]);
});

test('each source lands in its section, and voice rules reach a draft to their person only', () => {
  const p = picture(
    careLine(care({})),
    careLine(
      care({
        id: 'you-said:style:x',
        by: 'questions',
        who: null,
        area: 'work',
        statement: 'You like short updates'
      })
    ),
    claimLine(told({}), LEARNED),
    claimLine(told({ id: 'c:l', source: LEARNED }), LEARNED),
    lessonLine(lesson({})),
    lessonLine(lesson({ id: 'l:all', effect: { voice: 'Never end with "Cheers".' } })),
    lessonLine(lesson({ id: 'l:o', kind: 'order', effect: { who: 'Nora', boost: 0.15 } })),
    lessonLine(lesson({ id: 'l:c', kind: 'close', effect: { kind: 'support' } }))
  );
  const got = linesFor(p, { hears: 'inside', speak: null });
  assert.deepEqual(
    {
      told: got.told.map((l) => l.source),
      cares: got.cares.map((l) => l.source),
      voice: got.voice
    },
    {
      told: ['told', 'learned'],
      cares: ['care', 'preference'],
      voice: [
        { rule: 'Replies to Marco: as short as possible.', who: 'Marco' },
        { rule: 'Never end with "Cheers".', who: null }
      ]
    }
  );
  // The rule's person is found by the one matcher, by id: "Marco" is Marco Bianchi.
  const idOf = (who: string) => (who === 'Marco' ? 'e:marco' : null);
  const marco = { id: 'e:marco', names: ['Marco Bianchi'], group: null };
  assert.deepEqual(voiceRules(got.voice, marco, idOf), [
    'Replies to Marco: as short as possible.',
    'Never end with "Cheers".'
  ]);
  const nora = { id: 'e:nora', names: ['Nora'], group: null };
  assert.deepEqual(voiceRules(got.voice, nora, idOf), ['Never end with "Cheers".']);
});

test("a group's voice rule reaches a draft to someone in that group, a person's by id", () => {
  const voice = [
    { rule: 'Warm, first names only.', who: 'family' },
    { rule: 'Formal, no jokes.', who: 'work' },
    { rule: 'Plain and dry.', who: 'my colleagues' },
    { rule: 'Short.', who: 'Nora' },
    { rule: 'No emoji.', who: null }
  ];
  const idOf = (who: string) => (who === 'Nora' ? 'e:nora' : null);
  const ines = { id: 'e:ines', names: ['Ines Varga'], group: 'family' as const };
  assert.deepEqual(voiceRules(voice, ines, idOf), ['Warm, first names only.', 'No emoji.']);
  const nora = { id: 'e:nora', names: ['Nora Quist'], group: 'work' as const };
  assert.deepEqual(voiceRules(voice, nora, idOf), ['Formal, no jokes.', 'Short.', 'No emoji.']);
  // A first name alone, or a group word not on the closed list, is never read.
  const otherNora = { id: 'e:nora2', names: ['Nora Fell'], group: null };
  assert.deepEqual(voiceRules(voice, otherNora, idOf), ['No emoji.']);
  assert.deepEqual(voiceRules(voice, { id: null, names: ['Family Odaro'], group: null }), [
    'No emoji.'
  ]);
  assert.deepEqual(voiceRules(voice, null), ['No emoji.']);
  // With no ids, a whole name as stored is the same person.
  assert.deepEqual(voiceRules(voice, { id: null, names: ['Nora'], group: null }), [
    'Short.',
    'No emoji.'
  ]);
});

test('only a line that keeps evenings or weekends as theirs names a window', () => {
  const rows: [string, string | null][] = [
    ['Keep my evenings free', 'evenings'],
    ['Evenings are family time', 'evenings'],
    ['Weekends are for family', 'weekends'],
    ['No work after 6', 'evenings'],
    ['I work evenings', null],
    ['evening class on Tuesdays', null],
    ['love weekend markets', null],
    ['My evenings are not free this month', null]
  ];
  assert.deepEqual(
    rows.map(([text]) => [text, windowOf(text)]),
    rows
  );
});

test('a typed evenings line protects evenings; a sure guess never holds work back', () => {
  const guess = care({
    id: 'time:evenings',
    area: 'time',
    who: null,
    statement: 'Evenings after 5:30 are yours',
    score: 92
  });
  const rows: { row: string; line: PictureLine | null; holds: boolean }[] = [
    {
      row: 'typed evenings line',
      line: careLine(typed('Keep my evenings free', 'you:e')),
      holds: true
    },
    { row: 'sure time guess', line: careLine(guess), holds: false },
    {
      row: 'the same guess confirmed',
      line: careLine({ ...guess, status: 'confirmed', answer: 'yes' }),
      holds: true
    },
    {
      row: 'heard learned line',
      line: claimLine(
        told({ id: 'c:e', source: LEARNED, text: 'Evenings are family time' }),
        LEARNED
      ),
      holds: false
    },
    {
      row: 'confirmed learned line',
      line: claimLine(madeMine({ id: 'c:e', text: 'Evenings are family time' }), LEARNED),
      holds: true
    }
  ];
  assert.deepEqual(
    rows.map((r) => ({ row: r.row, windows: orderInputs(picture(r.line)).windows })),
    rows.map((r) => ({
      row: r.row,
      windows: [{ window: 'evenings', holds: r.holds, from: r.line!.id }]
    }))
  );
});

test('an answer-formed preference touches no list item, whatever words they share', () => {
  const item = {
    id: 'k1',
    who: null,
    title: 'Can you finish the things on the board?',
    detail: null
  };
  const words = {
    area: 'work' as const,
    who: null,
    statement: 'Doing things well matters to you. Uuli helps you finish what counts.',
    score: 88
  };
  assert.deepEqual(
    touches(
      item,
      picture(careLine(care({ ...words, id: 'you-said:value:achievement', by: 'questions' })))
    ),
    []
  );
  // The same words as a work care Uuli is sure of would touch it, so the row tests the preference.
  assert.deepEqual(
    touches(item, picture(careLine(care({ ...words, id: 'work:topic:x', score: 92 })))),
    ['work:topic:x']
  );
});

test("a Yes on a person care touches that person's item, with no new read", () => {
  const item = { id: 'k2', who: 'Sam', title: 'Send the photos', detail: null };
  const asking = care({ score: 70 });
  assert.deepEqual(touches(item, picture(careLine(asking))), []);
  assert.deepEqual(
    touches(item, picture(careLine({ ...asking, status: 'confirmed', answer: 'yes' }))),
    [asking.id]
  );
});

test('each lesson that lifts gives the order one boost for its care or its person, a rule twice as much, and none names an item', () => {
  const p = picture(
    lessonLine(
      lesson({ id: 'l:c', kind: 'order', effect: { care: 'joys:topic:bread', boost: 0.15 } })
    ),
    lessonLine(lesson({ id: 'l:w', kind: 'order', effect: { who: 'Nora Diaz', boost: 0.15 } })),
    lessonLine(lesson({ id: 'l:r', kind: 'order', effect: { who: 'Ines', boost: 0.15 }, count: 3 }))
  );
  assert.deepEqual(orderInputs(p).boosts, [
    { care: 'joys:topic:bread', boost: 0.15 },
    { who: 'Nora Diaz', boost: 0.15 },
    { who: 'Ines', boost: 0.3 }
  ]);
});

test("a care leaves with no part of a person's name when names are kept back", () => {
  /** Names kept back and no role on the People page: the speaker gives nothing. */
  const off = () => undefined;
  const on = (name: string) => name;
  const rows = [
    {
      row: '1, full name',
      text: 'You answer Sam Rivera within minutes',
      who: 'Sam Rivera',
      speak: off,
      expected: 'You answer someone close to them within minutes'
    },
    {
      row: '2, first name only',
      text: 'You call Sam on Sundays, before Samba class',
      who: 'Sam Rivera',
      speak: off,
      expected: 'You call someone close to them on Sundays, before Samba class'
    },
    {
      row: '3, surname only',
      text: 'You reply to Rivera before lunch',
      who: 'Sam Rivera',
      speak: off,
      expected: 'You reply to someone close to them before lunch'
    },
    {
      row: '4, put in their words, naming the first name',
      text: 'I answer Sam the same day',
      who: 'Sam Rivera',
      speak: off,
      expected: 'I answer someone close to them the same day'
    },
    {
      row: '5, a name that is also a common word',
      text: 'You call Joy, and it brings you joy',
      who: 'Joy',
      speak: off,
      // Any case: the rule hides rather than leaks, so the common word goes with the name.
      expected: 'You call someone close to them, and it brings you someone close to them'
    },
    {
      row: '6, sharing on keeps the name',
      text: 'You answer Sam Rivera within minutes',
      who: 'Sam Rivera',
      speak: on,
      expected: 'You answer Sam Rivera within minutes'
    },
    {
      row: '7, a care with no person',
      text: 'Weekends are for family',
      who: null,
      speak: off,
      expected: 'Weekends are for family'
    },
    {
      row: '8, a one-word name inside a longer word',
      text: 'You call Sam before Samba class',
      who: 'Sam',
      speak: off,
      expected: 'You call someone close to them before Samba class'
    }
  ];
  assert.deepEqual(
    rows.map((r) => ({ row: r.row, out: nameOut(r.text, r.who, r.speak) })),
    rows.map((r) => ({ row: r.row, out: r.expected }))
  );
  // linesFor names every care line this way.
  const named = linesFor(picture(careLine(care({ status: 'confirmed', answer: 'yes' }))), {
    hears: 'connected',
    speak: (name) => (name === 'Sam Rivera' ? 'your partner' : undefined)
  });
  assert.deepEqual(
    named.cares.map((l) => l.text),
    ['You answer your partner within minutes']
  );
});

test('the picture reads every store once: cares not declined, what the user told as it stands, learned lines, lessons in force', async () => {
  const { memory } = await import('@uuli/memory');
  const store = await import('../src/lib/server/cares/store.ts');
  const lessons = await import('../src/lib/server/lessons/index.ts');
  const mem = await memory();
  const now = new Date(AT);
  await store.syncInferred(
    [
      {
        id: 'people:quick:sam',
        area: 'people',
        statement: 'You answer Sam within minutes',
        question: 'q?',
        who: 'Sam',
        evidence: [],
        score: 92
      },
      {
        id: 'joys:topic:jazz',
        area: 'joys',
        statement: 'You make time for jazz',
        question: 'q?',
        evidence: [],
        score: 70
      },
      {
        id: 'time:weekends',
        area: 'time',
        statement: 'Weekends are yours',
        question: 'q?',
        evidence: [],
        score: 92
      }
    ],
    now
  );
  assert.ok(await store.answerCare('time:weekends', 'no', now));
  const typedCare = (await store.addCare('Keep my evenings free', now)).care!;
  // As the truth layer holds them: a line of Uuli's the user replaced stands as their words.
  await seedBeliefs([
    belief({ id: 'b:own' }),
    belief({
      id: 'b:fixed',
      by: 'uuli.reveal',
      statement: 'You run every morning',
      status: 'corrected',
      yourWords: 'I stopped running'
    }),
    belief({ id: 'b:heard', by: 'uuli.chat', statement: 'You play chess' }),
    belief({ id: 'b:sure', by: 'uuli.reveal', statement: 'You like maps' })
  ]);
  await lessons.learn(
    { kind: 'voice', key: 'voice:a', text: 'Short to Marco', why: '', effect: { voice: 'Short.' } },
    now
  );
  await lessons.learn(
    {
      kind: 'reaction',
      key: 'reaction:a',
      text: 'No reaction to lunch',
      why: '',
      effect: { like: 'Lunch?' }
    },
    now
  );
  const voice = (await lessons.learnedThisWeek(now)).find((l) => l.kind === 'voice')!;

  const p = await readPicture();
  assert.deepEqual(
    p.lines.map((l) => [l.id, l.standing, l.text]).toSorted(),
    [
      ['people:quick:sam', 'sure', 'You answer Sam within minutes'],
      [typedCare.id, 'said', 'Keep my evenings free'],
      [claimFor('b:own'), 'said', "You're vegetarian"],
      [claimFor('b:fixed'), 'said', 'I stopped running'],
      [claimFor('b:heard'), 'heard', 'You play chess'],
      [voice.id, 'sure', 'Short to Marco']
    ].toSorted()
  );
});

// Table 7: the readers. One world holds every kind of care, belief and lesson, each left as the
// user's own action leaves it, and every reader that hears the picture is driven through its
// production prompt, with a stand-in for the user's AI where the reader calls one.

// A Wednesday evening on the Mac's own clock, in any zone, so the typed evenings line is in force.
const EVENING = new Date(2026, 10, 25, 21, 0);
const SUMMARY = '## This Mac\n- A made-up Mac';
/** What an MCP tool is asked; a tool not named here takes no arguments. */
const MCP_ARGS: Record<string, Record<string, unknown>> = {
  search_thoughts: { query: 'venue contract' }
};

/**
 * How a kind shows in one reader's text. `guess`: every line naming it carries `GUESS_MARK`;
 * `own`: named as the user's, unmarked; `not-true`: the claim only as "Not true, they said"
 * (no row expects it since decision 7: nothing about a rejected line is sent);
 * `words`: the user's correction alone, never the claim; `acts`: the order does what it says.
 * `mixed`, `as-fact` and `leaked` are never expected: a guess sometimes unmarked, a corrected
 * claim said as true, a replaced line said at all.
 */
type Shown =
  'absent' | 'own' | 'guess' | 'not-true' | 'words' | 'acts' | 'mixed' | 'as-fact' | 'leaked';

interface Kind {
  /** The text the kind is named by in a reader's text. */
  says: string;
  /** A corrected claim: said only as not true, if at all. */
  claim?: string;
  /** A line the user's own words replaced: it never appears. */
  never?: string;
  /** What the order's text says when the kind acts on it. */
  acts?: string;
  /** Uuli's guess: no MCP reader may name it without `GUESS_MARK`. */
  guess?: true;
  expect: Partial<Record<string, Shown>>;
}

const INSIDE_CARES = ['chat', 'panel', 'make', 'ready', 'read'] as const;
const CONNECTED_CARES = ['who_am_i', 'search_thoughts', 'how_i_work'] as const;
const INSIDE_TOLD = ['chat', 'panel', 'make', 'ready', 'reveal', 'mirror'] as const;
const CONNECTED_TOLD = ['who_am_i', 'search_thoughts', 'how_i_work'] as const;
/** Recall's readers and who_am_i send what Uuli believes and the reveal's headline. */
const BELIEVES = ['chat', 'panel', 'make', 'who_am_i', 'search_thoughts'] as const;
const DRAFTERS = ['chat', 'panel', 'make', 'ready'] as const;
/**
 * Readers that read the truth layer (piece 3b): a claim the user replaced never reaches them,
 * their words do; a correction with no words sends nothing about the claim (decision 7).
 */
const TRUTH_TOLD = ['chat', 'panel', 'make', 'who_am_i', 'search_thoughts'] as const;

const all = (readers: readonly string[], shown: Shown) =>
  Object.fromEntries(readers.map((r) => [r, shown]));

/**
 * EXPECT[kind][reader]; a reader a row leaves out expects the kind absent. The AI read hears only
 * what matters to the user, the reveal and the Mirror only what they told Uuli, and the order and
 * my_list only what a line does: a care in a why line, a lesson's lift, a kept evening.
 */
const KINDS: Record<string, Kind> = {
  'a care Uuli inferred at 49': { says: 'kayaking', expect: {} },
  'a care Uuli inferred at 70, still asked': { says: 'pottery', expect: {} },
  'a care Uuli is sure of, at 92': {
    says: 'Harbor survey',
    guess: true,
    expect: {
      ...all([...INSIDE_CARES, ...CONNECTED_CARES], 'guess'),
      order: 'guess',
      my_list: 'guess'
    }
  },
  'a care the user said yes to': {
    says: 'You make time for violin',
    expect: all([...INSIDE_CARES, ...CONNECTED_CARES], 'own')
  },
  'a care the user said holds most days': {
    says: 'You make time for running, most days',
    expect: all([...INSIDE_CARES, ...CONNECTED_CARES], 'own')
  },
  'a care the user put in their own words': {
    says: 'Chess club every Thursday',
    never: 'You make time for chess',
    expect: all([...INSIDE_CARES, ...CONNECTED_CARES], 'own')
  },
  'a care the user said no to': { says: 'golf', expect: {} },
  'a care the user said no to, then Undo': {
    says: 'sailing',
    guess: true,
    expect: all([...INSIDE_CARES, ...CONNECTED_CARES], 'guess')
  },
  "a care That's wrong took off who_am_i": { says: 'tennis', expect: {} },
  'a care the user typed': {
    says: 'Keep my evenings free',
    acts: 'work waits until',
    expect: { ...all([...INSIDE_CARES, ...CONNECTED_CARES], 'own'), order: 'acts' }
  },
  "a preference the user's answers formed": {
    says: 'Uuli keeps drafts brief for you',
    expect: all([...INSIDE_CARES, ...CONNECTED_CARES], 'own')
  },
  'a preference the user put in their own words': {
    says: 'Plain words, no jargon',
    never: 'Uuli writes formally for you',
    expect: all([...INSIDE_CARES, ...CONNECTED_CARES], 'own')
  },
  'a belief the user wrote': {
    says: "I'm vegetarian",
    expect: all([...INSIDE_TOLD, ...CONNECTED_TOLD], 'own')
  },
  "Uuli's belief, not confirmed": {
    says: 'You like maps',
    guess: true,
    // The Mirror lists what the reveal already told them, a guess marked as recall marks it.
    expect: { ...all(BELIEVES, 'guess'), mirror: 'guess' }
  },
  "Uuli's belief, confirmed": {
    says: 'You like trains',
    expect: { ...all(BELIEVES, 'own'), mirror: 'own' }
  },
  "That's wrong on a belief, with the user's words": {
    says: 'I stopped running in May',
    claim: 'You run every morning',
    // The user's words replace the claim: no reader says the old claim, even as not true.
    expect: {
      ...all(INSIDE_TOLD, 'words'),
      ...all(CONNECTED_TOLD, 'words'),
      ...all(TRUTH_TOLD, 'words')
    }
  },
  "That's wrong on a belief, with no words": {
    says: 'You love jazz',
    claim: 'You love jazz',
    // Nothing about a rejected line reaches any AI, not even that it was wrong (decision 7).
    expect: {}
  },
  "That's wrong on a belief, then Undo": {
    says: 'You collect stamps',
    guess: true,
    expect: { ...all(BELIEVES, 'guess'), mirror: 'guess' }
  },
  "That's wrong on a belief who_am_i sent": {
    says: 'You like opera',
    claim: 'You like opera',
    // Nothing about a rejected line reaches any AI, not even that it was wrong (decision 7).
    expect: {}
  },
  "That's wrong on another line who_am_i sent": {
    says: 'You use Photoshop daily',
    claim: 'You use Photoshop daily',
    // Nothing about a rejected line reaches any AI, not even that it was wrong (decision 7).
    expect: {}
  },
  'a line a chat learned, not confirmed': {
    says: 'You play the cello',
    guess: true,
    expect: all([...INSIDE_TOLD, ...CONNECTED_TOLD], 'guess')
  },
  // No code decides the quote says no more than the statement, so the statement goes, a guess,
  // and the quote stays on its event.
  "a line a chat learned in the user's own quote, not confirmed": {
    says: 'You grow tomatoes',
    never: 'I grow tomatoes',
    guess: true,
    expect: all([...INSIDE_TOLD, ...CONNECTED_TOLD], 'guess')
  },
  "a line a chat learned, That's me": {
    says: 'You keep bees',
    expect: all([...INSIDE_TOLD, ...CONNECTED_TOLD], 'own')
  },
  "a line a chat learned, That's wrong with the user's words": {
    says: 'Only a little Dutch',
    claim: 'You speak Dutch',
    // The user's words replace the claim: no reader says the old claim, even as not true.
    expect: {
      ...all(INSIDE_TOLD, 'words'),
      ...all(CONNECTED_TOLD, 'words'),
      ...all(TRUTH_TOLD, 'words')
    }
  },
  "the reveal's headline": {
    says: 'Someone who sails on Sundays',
    guess: true,
    expect: all(BELIEVES, 'guess')
  },
  'a voice lesson for every draft': {
    says: 'Sign off with Cheers',
    expect: all(DRAFTERS, 'own')
  },
  'a voice lesson the user took back': { says: 'exclamation marks', expect: {} },
  'an order lesson': {
    says: 'Asks from Marco come first',
    acts: 'Marco comes before Pat',
    expect: { order: 'acts' }
  },
  'a close lesson': { says: 'Promises close when you say so', expect: {} },
  'a question lesson': { says: 'Fewer questions about lunch', expect: {} },
  'a reaction the user took back': { says: 'lunch photos', expect: {} }
};

/** How `kind` shows in `text`, by the lines that name it. */
function shownIn(text: string, kind: Kind): Shown {
  const lines = text.split('\n');
  const naming = (s: string) => lines.filter((l) => l.includes(s));
  if (kind.never && text.includes(kind.never)) return 'leaked';
  if (kind.claim && text.includes(kind.claim))
    return naming(kind.claim).every((l) => l.includes('Not true, they said: '))
      ? 'not-true'
      : 'as-fact';
  if (kind.claim && kind.says !== kind.claim && text.includes(kind.says)) return 'words';
  if (kind.acts && text.includes(kind.acts)) return 'acts';
  const said = naming(kind.says);
  if (!said.length) return 'absent';
  const marked = said.filter((l) => l.indexOf(GUESS_MARK) > l.indexOf(kind.says)).length;
  return marked === said.length ? 'guess' : marked === 0 ? 'own' : 'mixed';
}

/** Builds the world, every kind left by the store call the user's action makes. */
async function buildWorld(one: number[]): Promise<void> {
  const { memory } = await import('@uuli/memory');
  const store = await import('../src/lib/server/cares/store.ts');
  const lessons = await import('../src/lib/server/lessons/index.ts');
  const { savePreferences } = await import('../src/lib/server/knowyou/index.ts');
  const { confirmLearned, keepTelling } = await import('../src/lib/server/learned.ts');
  const corrections = await import('../src/lib/server/corrections.ts');
  const mem = await memory();
  // The read test above wrote to this memory; the world starts from empty stores.
  for (const t of ['cares', 'claims', 'lessons', 'keepers']) await mem.db.query(`delete from ${t}`);

  const inferred = (id: string, statement: string, score: number) => ({
    id,
    area: id.startsWith('work:') ? ('work' as const) : ('joys' as const),
    statement,
    question: 'q?',
    evidence: [],
    score
  });
  await store.syncInferred(
    [
      inferred('joys:topic:kayaking', 'You make time for kayaking', 49),
      inferred('joys:topic:pottery', 'You make time for pottery', 70),
      inferred('work:topic:harbor', 'Harbor survey is a big part of your work right now', 92),
      inferred('joys:topic:violin', 'You make time for violin', 70),
      inferred('joys:topic:running', 'You make time for running', 70),
      inferred('joys:topic:chess', 'You make time for chess', 70),
      inferred('joys:topic:golf', 'You make time for golf', 92),
      inferred('joys:topic:sailing', 'You make time for sailing', 92),
      inferred('joys:topic:tennis', 'You make time for tennis', 92)
    ],
    EVENING
  );
  assert.ok(await store.answerCare('joys:topic:violin', 'yes', EVENING));
  assert.ok(await store.answerCare('joys:topic:running', 'most', EVENING));
  assert.ok((await store.sayItBetter('joys:topic:chess', 'Chess club every Thursday', EVENING)).ok);
  assert.ok(await store.answerCare('joys:topic:golf', 'no', EVENING));
  const sailing = (await store.listCares()).find((c) => c.id === 'joys:topic:sailing')!;
  assert.ok(await store.answerCare('joys:topic:sailing', 'no', EVENING));
  assert.ok(await store.undoDecline('joys:topic:sailing', sailing));
  assert.ok(await corrections.sayWrong({ care: 'joys:topic:tennis' }));
  assert.ok((await store.addCare('Keep my evenings free', EVENING)).ok);
  const preference = (id: string, statement: string) => ({
    id,
    area: 'standards' as const,
    statement,
    from: [],
    score: 80
  });
  await savePreferences(
    [
      preference('pref:brief', 'Uuli keeps drafts brief for you'),
      preference('pref:plain', 'Uuli writes formally for you')
    ],
    EVENING
  );
  assert.ok((await store.sayItBetter('pref:plain', 'Plain words, no jargon', EVENING)).ok);

  // Written as their writers write them: the beliefs, and their claims beside them.
  await seedBeliefs(
    [
      belief({ id: 'b:veg', statement: "I'm vegetarian" }),
      belief({ id: 'b:maps', by: 'uuli.reveal', statement: 'You like maps' }),
      belief({
        id: 'b:trains',
        by: 'uuli.reveal',
        statement: 'You like trains',
        status: 'confirmed'
      }),
      belief({ id: 'b:run', by: 'uuli.reveal', statement: 'You run every morning' }),
      belief({ id: 'b:jazz', by: 'uuli.reveal', statement: 'You love jazz' }),
      belief({ id: 'b:stamps', by: 'uuli.reveal', statement: 'You collect stamps' }),
      belief({ id: 'b:opera', by: 'uuli.reveal', statement: 'You like opera' }),
      belief({ id: 'b:cello', by: 'uuli.chat', statement: 'You play the cello' }),
      belief({ id: 'b:bees', by: 'uuli.chat', statement: 'You keep bees' }),
      belief({ id: 'b:dutch', by: 'uuli.chat', statement: 'You speak Dutch' })
    ].map((b) => ({ ...b, embedding: one }))
  );
  // Each correction as the press makes it: by id, on the claim (`/api/truth`).
  const { notRight, undoChange } = await import('../src/lib/server/truth/bind.ts');
  await notRight(claimFor('b:run')!, { words: 'I stopped running in May' });
  await notRight(claimFor('b:jazz')!);
  const stamps = await notRight(claimFor('b:stamps')!);
  await undoChange(stamps.change!);
  assert.ok(await corrections.sayWrong({ claim: claimFor('b:opera')! }));
  assert.ok(await corrections.sayWrong({ line: 'You use Photoshop daily' }));
  assert.equal((await confirmLearned('b:bees')).status, 'confirmed');
  await notRight(claimFor('b:dutch')!, { words: 'Only a little Dutch' });
  const tomatoes = 'I grow tomatoes';
  const taught = await keepTelling(
    { statement: 'You grow tomatoes', kind: 'habit', quote: tomatoes },
    { chat: 'c:tomatoes', message: 'c:tomatoes:m' }
  );
  assert.ok(taught, 'the line is learned from its quote');

  const learn = async (kind: Lesson['kind'], key: string, text: string, effect: Lesson['effect']) =>
    (await lessons.learn({ kind, key, text, why: '', effect }, EVENING))!;
  await learn('voice', 'voice:cheers', 'Sign off with Cheers', { voice: 'Sign off with Cheers' });
  const exclaim = await learn('voice', 'voice:exclaim', 'No exclamation marks', {
    voice: 'Never use exclamation marks'
  });
  assert.ok(await lessons.unlearn(exclaim.id, EVENING));
  await learn('order', 'order:who:marco', 'Asks from Marco come first', {
    boost: 30,
    who: 'Marco'
  });
  await learn('close', 'close:promise', 'Promises close when you say so', { kind: 'promise' });
  await learn('question', 'question:lunch', 'Fewer questions about lunch', {});
  await learn('reaction', 'reaction:lunch', 'No reaction to lunch photos', { like: 'Lunch?' });

  // Two asks alike but for who sent them, so only a lesson about one can put it first.
  await mem.db.query(
    `insert into keepers (id, kind, title, detail, who, app, found, title_by) values
     ('k:marco', 'ask', 'Review the venue contract', 'can you look at it?', 'Marco', 'Slack', $1, 'them'),
     ('k:pat', 'ask', 'Review the venue contract', 'can you look at it?', 'Pat', 'Slack', $1, 'them'),
     ('k:harbor', 'promise', 'Send the harbor survey notes', null, null, null, $1, 'you')`,
    [EVENING.toISOString()]
  );
  await mem.setSetting('access', {
    aiReadsText: true,
    sources: {},
    folders: [],
    agent: { cli: 'claude' }
  });
  await mem.setSetting('watch', { on: true, pausedUntil: null, aiSort: true });
  await mem.setSetting('summary', SUMMARY);
  // Only the fields who_am_i and recall read of a reveal.
  await mem.saveReveal('r:world', 'run:world', {
    headline: 'Someone who sails on Sundays',
    name: 'Ada Lane',
    observations: [],
    questions: [],
    withheld: []
  } as never);
  const { formHeadline } = await import('../src/lib/server/truth/formed.ts');
  await formHeadline({ headline: 'Someone who sails on Sundays' }, EVENING);
}

/** One MCP tool call through the server's real handler and token, as the text the AI reads. */
const mcpCall = (name: string) => call(name, MCP_ARGS[name] ?? {});

/**
 * Every reader's text: each AI reader's prompt as it is sent, the order as its places and why
 * lines say, and every MCP tool whose exit hears the picture as the connected AI (`EXITS`), so a
 * new one joins the table unasked.
 */
async function readersText(): Promise<Record<string, string>> {
  const { memory } = await import('@uuli/memory');
  const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
  const { fakeCli } = await import('./fake-cli.ts');
  const { EXITS, openGate } = await import('../src/lib/server/gate/index.ts');
  const { chatPrompt } = await import('../src/lib/server/ask.ts');
  const { howTheyWrite } = await import('../src/lib/server/live/draft-tool.ts');
  const { panelPrompt } = await import('../src/lib/server/overlay.ts');
  const { draftPrompt } = await import('../src/lib/server/drafts.ts');
  const { readyPrompt } = await import('../src/lib/server/ready/index.ts');
  const { readItems } = await import('../src/lib/server/reads/index.ts');
  const { orderList } = await import('../src/lib/server/order/index.ts');
  const { listRows } = await import('../src/lib/server/truth/list.ts');
  const { revealPrompt } = await import('../src/lib/server/think.ts');
  const { mirrorPrompt } = await import('../src/lib/server/mirror.ts');
  const db = (await memory()).db;
  // The AI read answers with no reads; only what it was sent is read here.
  const cli = fakeCli(() => ({ value: { items: [] } }));
  useCliRunner(cli.runner);
  try {
    const selection = 'Can you review the venue contract?';
    const pat = (await listRows({ status: 'open' })).find((k) => k.id === 'k:pat')!;
    const ready = await readyPrompt(pat, await openGate('ready'), EVENING);
    assert.equal(await readItems(EVENING, { ai: true }), 3);
    const { ordered } = await orderList(EVENING);
    const score = new Map(ordered.items.map((p) => [p.id, p.score]));
    const text: Record<string, string> = {
      // A chat writes a piece with the voice its AI asks for (`how_they_write`), through its gate.
      chat: [
        (await chatPrompt({ question: 'Write a reply to Pat about the venue contract' })).text,
        JSON.stringify(
          await howTheyWrite(
            {},
            { register: 'texting', to: 'Pat', about: 'the venue contract' },
            await openGate('live:how_they_write')
          )
        )
      ].join('\n'),
      panel: (
        await panelPrompt(
          'draft',
          { app: 'Slack', bundle: 'com.tinyspeck.slackmacgap', selection },
          'say yes',
          EVENING
        )
      ).request.prompt.text,
      make: (await draftPrompt('reply', 'say yes', selection)).text,
      ready: ready?.prompt.text ?? '',
      read: cli.runs.map((r) => r.input).join('\n'),
      order: [
        ...ordered.items.map((p) => p.why),
        ...(score.get('k:marco')! > score.get('k:pat')! ? ['Marco comes before Pat'] : []),
        ...(ordered.protected ? ['work waits until the evening ends'] : [])
      ].join('\n'),
      reveal: await revealPrompt(SUMMARY, EVENING),
      mirror: (await mirrorPrompt()).request.prompt.text
    };
    for (const exit of Object.keys(EXITS) as (keyof typeof EXITS)[])
      if (EXITS[exit].picture === 'connected') {
        const tool = exit.replace(/^mcp:/, '');
        text[tool] = await mcpCall(tool);
      }
    return text;
  } finally {
    useCliRunner(null);
  }
}

let world: Promise<Record<string, string>> | undefined;
/** The world built and every reader driven, once for both rows that read them. */
function readWorld(): Promise<Record<string, string>> {
  world ??= (async () => {
    const { useEmbedder } = await import('@uuli/models');
    // One meaning for every text, so every belief and topic is as near any question as can be,
    // and what a reader leaves out it leaves by its own rule, never by distance.
    const one = Array.from({ length: 384 }, (_, d) => (d === 0 ? 1 : 0));
    useEmbedder(async (texts) => texts.map(() => one));
    await buildWorld(one);
    return readersText();
  })();
  return world;
}

test('every kind of care, claim and lesson reaches every reader as its row says, a guess always marked, and a replaced claim only as the user said it', async () => {
  const text = await readWorld();
  const readers = Object.keys(text);
  const declared = new Set(Object.values(KINDS).flatMap((k) => Object.keys(k.expect)));
  assert.deepEqual(
    [...declared].filter((r) => !readers.includes(r)),
    [],
    'every reader a row names is driven'
  );
  // Each cell that differs, as "kind | reader: shown, expected", so a red names every cell.
  const differs = Object.entries(KINDS).flatMap(([name, kind]) =>
    readers.flatMap((r) => {
      const shown = shownIn(text[r], kind);
      const expected = kind.expect[r] ?? 'absent';
      return shown === expected ? [] : [`${name} | ${r}: ${shown}, expected ${expected}`];
    })
  );
  assert.deepEqual(differs, []);
});

test('no reader the connected AI hears names a guess without the mark', async () => {
  const text = await readWorld();
  const { EXITS } = await import('../src/lib/server/gate/index.ts');
  const connected = (Object.keys(EXITS) as (keyof typeof EXITS)[])
    .filter((e) => EXITS[e].picture === 'connected')
    .map((e) => e.replace(/^mcp:/, ''));
  assert.ok(connected.length >= 4, 'the MCP readers are found from EXITS');
  const unmarked = connected.flatMap((r) =>
    Object.entries(KINDS)
      .filter(([, k]) => k.guess && !['guess', 'absent'].includes(shownIn(text[r], k)))
      .map(([name]) => `${r}: ${name}`)
  );
  assert.deepEqual(unmarked, []);
});
