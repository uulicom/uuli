// The reveal's evidence is gated in code: a page read for months reaches the AI as a pattern with
// its weeks, a one-night burst is only a dated moment, pages weigh their active minutes, sign-in and error
// pages never come, a repo says whose it is, and commits made with an AI agent are counted apart
// from the user's own hours. Every page, search, repo, owner and topic is made up.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RawItem, Topic } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('reveal-evidence', { closeMemory: true });

const {
  isNoisePage,
  isPattern,
  momentLines,
  momentOf,
  momentOnlyTags,
  MOMENTS_HEADING,
  ownedBy,
  ownersOf,
  packsParts,
  PATTERN_BAR,
  PATTERNS_HEADING,
  STEADY,
  steadyWords,
  subjectSpread
} = await import('#lib/server/reveal/packs.ts');
const { Cites } = await import('#lib/server/truth/about.ts');

const NOW = new Date(2026, 10, 28, 12);
const local = (month: number, day: number, hour = 20, minute = 0) =>
  new Date(2026, month - 1, day, hour, minute);

type Facts = NonNullable<RawItem['facts']>;
const page = (body: string, at: Date, facts: Facts): RawItem & { at: string } => ({
  source: 'browser',
  kind: 'page',
  key: body,
  label: body,
  text: `A page, open in ${facts.minutes} different minutes in 180 days.`,
  weight: Number(facts.minutes),
  at: at.toISOString(),
  facts: { site: 'example.com', ...facts },
  body: `${body} (example.com)`
});
const search = (term: string, at: Date, facts: Facts): RawItem & { at: string } => ({
  source: 'browser',
  kind: 'search',
  key: term,
  label: term,
  text: 'A search you made once in 180 days.',
  weight: Number(facts.times),
  at: at.toISOString(),
  facts,
  body: term
});
const commit = (subject: string, at: Date, agent = false): RawItem & { at: string } => ({
  source: 'git',
  kind: 'commit',
  key: subject,
  label: subject,
  text: `A commit to lantern${agent ? ', made with an AI agent' : ''}.`,
  weight: 1,
  at: at.toISOString(),
  facts: { repo: 'lantern', ...(agent ? { agent: true } : {}) },
  body: subject
});

/** Six months of bread against one evening of drone searches. */
const BREAD = page('Sourdough starter schedule', local(11, 27), {
  minutes: 34,
  weeks: 20,
  first: '2026-06-02',
  'm2026-06': 6,
  'm2026-07': 6,
  'm2026-08': 6,
  'm2026-09': 6,
  'm2026-10': 7,
  'm2026-11': 3
});
const CRACKERS = page('Sourdough discard crackers', local(10, 30), {
  minutes: 4,
  weeks: 3,
  first: '2026-09-12',
  'm2026-09': 2,
  'm2026-10': 2
});
const KETTLE = page('Kettle descaling guide', local(11, 21), {
  minutes: 4,
  weeks: 1,
  first: '2026-11-20',
  'm2026-11': 4
});
const DRONES = [
  'drone laws uk',
  'drone weight limit',
  'drone flying near parks',
  'drone insurance',
  'drone registration',
  'drone pilot test',
  'best beginner drone',
  'drone height limit',
  'drone no fly zones'
].map((term, i) =>
  search(term, local(11, 3, 23, 10 + i * 2), {
    times: 1,
    weeks: 1,
    first: '2026-11-03',
    'm2026-11': 1
  })
);
// Lantern is worked on across three weeks, two of its commits made with an AI agent at night.
const COMMITS = [
  commit('Sketch the lantern frame', local(10, 27, 15)),
  commit('Paint the shade', local(11, 4, 15)),
  commit('Add the dimmer', local(11, 11, 1), true),
  commit('Tidy the wiring', local(11, 13, 2), true)
];

const ITEMS = [BREAD, CRACKERS, KETTLE, ...DRONES, ...COMMITS];
const lines = (topics: Topic[] = [], items = ITEMS) =>
  momentLines(items.map(momentOf), NOW.getTime(), new Cites(), topics);
const pack = (id: string, topics?: Topic[], items?: (RawItem & { at: string })[]) =>
  lines(topics, items)
    .filter((l) => l.pack === id)
    .map((l) => l.text);

test('a moment keeps the minutes, weeks, first day, months and agent mark its item carries', () => {
  const m = momentOf(BREAD);
  assert.equal(m.minutes, 34);
  assert.equal(m.weeks, 20);
  assert.equal(m.first?.getTime(), new Date(2026, 5, 2).getTime());
  assert.equal(m.months?.size, 6);
  assert.equal(m.source, 'browser');
  assert.equal(momentOf(DRONES[0]).minutes, 1);
  assert.equal(momentOf(COMMITS[2]).agent, true);
  assert.equal(momentOf(COMMITS[0]).agent, undefined);
});

test('the steady pack leads with what was seen across the most weeks, never a one-night burst', () => {
  const steady = pack('steady');
  assert.ok(steady.length <= STEADY + 10, String(steady));
  assert.equal(
    steady[0],
    '- page: "Sourdough starter schedule (example.com)", 34 minutes (seen in 20 weeks, 2 Jun to 27 Nov)'
  );
  assert.ok(steady.some((l) => l.startsWith('- page: "Sourdough discard crackers')));
  assert.ok(!steady.some((l) => l.includes('drone')), String(steady));
  assert.ok(!steady.some((l) => l.includes('Kettle')), String(steady));
  // The word that lasts, across the weeks its pages span.
  assert.ok(
    steady.some((l) =>
      l.startsWith('- The word "sourdough": in 2 pages and searches across at least 20 weeks')
    ),
    String(steady)
  );
});

test('something new this month is a dated moment, never a steady line', () => {
  const moments = pack('moments');
  assert.ok(
    moments.some((l) =>
      l.includes('new this month, page: "Kettle descaling guide (example.com)", 4 minutes')
    ),
    String(moments)
  );
});

test('a one-night chain of searches is one dated moment, one sitting', () => {
  const moments = pack('moments').filter((l) => l.includes('searches:'));
  assert.equal(moments.length, 1);
  assert.match(moments[0], /^- Tue 3 Nov, 11:10 PM, one sitting, 9 searches: "drone laws uk" → /);
  assert.match(moments[0], / \[M\d+\]$/);
  assert.equal(pack('holes').length, 0);
});

test('a six-month habit is a pattern and a one-night burst is only a moment', () => {
  const all = lines();
  const patterns = all.filter((l) => l.pack !== 'moments' && l.pack !== 'asked');
  assert.ok(patterns.some((l) => l.text.includes('Sourdough starter schedule')));
  assert.ok(!patterns.some((l) => /drone/i.test(l.text)), String(patterns.map((l) => l.text)));
  assert.ok(pack('moments').some((l) => l.includes('drone laws uk')));
});

test('months are named only from what clears the bar, never from one sitting in them', () => {
  const seasons = pack('seasons');
  assert.equal(
    seasons.find((l) => l.startsWith('- June 2026')),
    '- June 2026: "Sourdough starter schedule (example.com)"'
  );
  const nov = seasons.find((l) => l.startsWith('- November 2026'));
  assert.equal(nov, '- November 2026: "Sourdough starter schedule (example.com)"');
});

test("commits made with an AI agent are counted apart, and an agent's nights are never a pattern of theirs", () => {
  const work = pack('work');
  assert.ok(
    work[0].startsWith('### lantern, no hosted copy found [R1]: 4 commits in 3 weeks'),
    work[0]
  );
  assert.ok(
    work[0].endsWith(
      ", 2 of them made with an AI agent; 0 of the user's own between midnight and 5am, and 2 of the agent's, which are the agent's hours, not the user's"
    ),
    work[0]
  );
  assert.ok(work.includes('- Wed 11 Nov, 1 AM: "Add the dimmer" (with an AI agent)'), String(work));
  assert.ok(work.includes('- Tue 27 Oct, 3 PM: "Sketch the lantern frame"'), String(work));
  assert.deepEqual(pack('night'), []);
  assert.ok(!pack('moments').some((l) => l.includes('after midnight')));
});

test('a repo worked on in one week is a moment, not a pattern', () => {
  const week = [
    commit('Start the kite', local(11, 16, 10)),
    commit('Glue the spars', local(11, 16, 10, 20))
  ];
  assert.deepEqual(pack('work', [], week), []);
  const moments = pack('moments', [], week);
  assert.equal(moments.length, 1);
  assert.match(
    moments[0],
    /^- Mon 16 Nov, 10 AM, lantern, no hosted copy found \[R1\]: 2 commits, on one day: /
  );
});

test('with no agent commits, the work header reads as it always has', () => {
  const own = momentLines(
    [COMMITS[0], COMMITS[1], commit('Fit the glass', local(11, 20, 15))].map(momentOf),
    NOW.getTime(),
    new Cites()
  );
  assert.match(own[0].text, /: 3 commits in 3 weeks, from .*, 0 between midnight and 5am$/);
});

test("this run's topics join the packs when they clear the bar, with space reserved for quieter kinds", () => {
  assert.deepEqual(pack('topics'), []);
  const topic = (i: number, months: Record<string, number>): Topic => ({
    id: `t${i}`,
    sources: ['browser'],
    kinds: ['page'],
    size: 3,
    weight: 100 - i,
    keywords: [`word${i}`, 'bread'],
    examples: [`Example ${i}`],
    months,
    hours: { h20: 3 },
    last: local(11, 20).toISOString(),
    members: []
  });
  const lasting = { '2026-09': 1, '2026-10': 1, '2026-11': 1 };
  const topics = pack('topics', [
    ...Array.from({ length: 28 }, (_, i) => topic(i, lasting)),
    { ...topic(98, lasting), sources: ['files'], kinds: ['doc'] },
    topic(99, { '2026-11': 3 })
  ]);
  assert.equal(topics.length, 24);
  assert.ok(topics.some((l) => l.startsWith('- id t98 |')));
  assert.ok(topics[0].startsWith('- id t0 | '), topics[0]);
  assert.ok(!topics.some((l) => l.startsWith('- id t27 ')));
  assert.deepEqual(pack('topics', [topic(99, { '2026-11': 3 })]), []);
});

test('a word needs two pages or searches over two weeks to be steady', () => {
  const words = steadyWords(DRONES.map(momentOf));
  assert.deepEqual(words, []);
});

test('the bar: three weeks, or two kinds of source over two weeks', () => {
  assert.equal(isPattern({ weeks: 3, sources: 1 }), true);
  assert.equal(isPattern({ weeks: 2, sources: 2 }), true);
  assert.equal(isPattern({ weeks: 2, sources: 1 }), false);
  assert.equal(isPattern({ weeks: 1, sources: 3 }), false);
  assert.equal(PATTERN_BAR.weeks, 3);
});

test('a subject seen in two kinds of source over two weeks clears the bar', () => {
  const kites = [
    page('Kite spar sizes', local(11, 9), { minutes: 2, weeks: 2, first: '2026-11-02' }),
    commit('Kite spars cut', local(11, 10, 15))
  ];
  const spread = subjectSpread(kites.map(momentOf));
  assert.deepEqual(spread.get('kite'), { weeks: 2, sources: 2 });
  assert.ok(pack('steady', [], kites).some((l) => l.includes('Kite spar sizes')));
});

test('a 51-minute game analysis of 60 page loads is one dated moment, never a habit', () => {
  // The scanner weighs it by its active minutes (`browser.ts`); one week of them is under the bar.
  const game = page('Game analysis', local(11, 20, 21, 51), {
    minutes: 51,
    weeks: 1,
    first: '2026-11-20'
  });
  assert.equal(momentOf(game).minutes, 51);
  assert.deepEqual(pack('steady', [], [game]), []);
  assert.deepEqual(pack('seasons', [], [game]), []);
  const moments = pack('moments', [], [game]);
  assert.ok(
    moments.some((l) =>
      l.includes('new this month, page: "Game analysis (example.com)", 51 minutes, within one week')
    ),
    String(moments)
  );
});

test('a page title with a one-time code never reaches the packs; a sign-in page is no secret', () => {
  const code = page('Your code is 482913', local(11, 20), {
    minutes: 9,
    weeks: 5,
    first: '2026-09-01'
  });
  const signIn = page('Sign in', local(11, 20), { minutes: 9, weeks: 5, first: '2026-09-01' });
  assert.equal(isNoisePage(momentOf(code)), true);
  assert.equal(isNoisePage(momentOf(signIn)), false);
  assert.equal(isNoisePage(momentOf(BREAD)), false);
  const all = lines([], [code, BREAD])
    .map((l) => l.text)
    .join('\n');
  assert.ok(!all.includes('482913'));
});
test('a repo an organisation owns says so in the work pack, and one with no remote says that', () => {
  const repo = (label: string, owner?: string): RawItem => ({
    source: 'git',
    kind: 'repo',
    key: label,
    label,
    text: `${label}: commits by you.`,
    weight: 5,
    facts: { commits90d: 5, ...(owner ? { owner, host: 'github.com' } : {}) }
  });
  const owners = ownersOf([repo('lantern', 'Harbor-Works'), repo('kiteshop')]);
  assert.equal(ownedBy(owners, 'kiteshop'), 'no hosted copy found');
  const work = momentLines(COMMITS.map(momentOf), NOW.getTime(), new Cites(), [], owners);
  assert.ok(
    work[0].text.startsWith(
      '### lantern, owned by the github.com account "Harbor-Works" [R1]: 4 commits'
    ),
    work[0].text
  );
});

test('the prompt gives patterns first and moments after, under the bar the code applies', () => {
  const parts = packsParts({
    profile: [],
    packs: [
      { id: 'moments', kind: 'moment', angle: 'Moments', lines: [{ text: '- a [M1]' }], chars: 7 },
      { id: 'steady', kind: 'pattern', angle: 'Steady', lines: [{ text: '- b' }], chars: 3 }
    ],
    chars: 10,
    withheld: [],
    ms: { scan: 0, build: 0 },
    scanned: 0,
    cites: {},
    momentTags: ['M1']
  });
  const text = parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).join('\n');
  assert.ok(text.indexOf(PATTERNS_HEADING) < text.indexOf(MOMENTS_HEADING));
  assert.ok(text.indexOf('- b') < text.indexOf('- a [M1]'));
  assert.ok(PATTERNS_HEADING.includes(`${PATTERN_BAR.weeks} different weeks`));
});

test('the tags only moment lines carry are the moment tags', () => {
  assert.deepEqual(
    momentOnlyTags([
      { kind: 'pattern', lines: [{ text: '### lantern [R1]: 4 commits' }] },
      { kind: 'moment', lines: [{ text: '- kite [R2] [M1]' }, { text: '- lantern [R1] [M2]' }] }
    ]),
    ['R2', 'M1', 'M2']
  );
});

test('after writing, a truth resting only on moments is dropped unless it gives a question, and what rested on it follows', async () => {
  const { checkClaims } = await import('#lib/server/reveal/write.ts');
  const truth = (spoken: string, about: string[], rests_on?: string[]) => ({
    spoken,
    confidence: 'high' as const,
    because: [],
    about,
    ...(rests_on ? { rests_on } : {})
  });
  // The question is the AI's field, never read from the sentence's "?".
  const asking = (spoken: string, about: string[]) => ({
    ...truth(spoken, about),
    question: { text: spoken, expects: 'open' as const }
  });
  const checked = checkClaims(
    {
      chapters: [
        {
          id: 'love',
          title: 'Play',
          opener: 'You play.',
          opener_rests_on: [1, 3],
          truths: [
            truth('You live for drones.', ['M1']),
            asking('Did the drone rules evening lead anywhere?', ['M1']),
            { ...truth('Bread is your weekly ritual.', ['R1', 'M2']), subject: 'Baking bread' }
          ]
        },
        {
          id: 'becoming',
          title: 'Next',
          opener: 'You change.',
          truths: [
            truth('Chess is your new obsession.', ['M2']),
            { ...truth('You feed the starter every week.', ['R1']), subject: 'Baking bread.' }
          ]
        },
        {
          id: 'mirror',
          title: 'Mirror',
          opener: 'Look.',
          truths: [truth('You keep rituals.', [], ['love-3', 'love-1'])]
        }
      ],
      headline: [
        { sentence: 'You fly drones.', rests_on: ['love-1'] },
        { sentence: 'You bake.', rests_on: ['love-3'] }
      ],
      focus: { ask: 'What next?', options: [] },
      close: 'Bye.'
    },
    new Set(['M1', 'M2'])
  );
  assert.deepEqual(
    checked.chapters.map((c) => c.id),
    ['love', 'mirror']
  );
  const love = checked.chapters[0];
  assert.deepEqual(
    love.truths.map((t) => t.spoken),
    ['Did the drone rules evening lead anywhere?', 'Bread is your weekly ritual.']
  );
  assert.equal(love.truths[0].confidence, 'low');
  assert.deepEqual(love.opener_rests_on, [2]);
  assert.deepEqual(checked.chapters[1].truths[0].rests_on, ['love-2']);
  assert.deepEqual(checked.headline, [{ sentence: 'You bake.', rests_on: ['love-2'] }]);
});

test('a burst of commits in eight repos cannot push a steady project out of the work pack', () => {
  const bursts = Array.from({ length: 8 * 20 }, (_, i) => ({
    ...commit(`Polish ${i}`, local(11, 27, 14, i % 20)),
    facts: { repo: `sprint-${Math.floor(i / 20)}` }
  }));
  assert.match(pack('work', [], [...bursts, ...COMMITS])[0], /lantern/);
});

test('a crowded last week leaves room for old, middle and new work and prompts', () => {
  const dates = [
    local(8, 3),
    local(9, 14),
    ...Array.from({ length: 50 }, (_, i) => local(11, 24, 1, i))
  ];
  const items = dates.map((at, i) => commit(`Task number ${i}.`, at));
  const prompts = items.map((i) => ({ ...i, source: 'agents' as const, kind: 'prompt' }));
  for (const [name, rows] of [
    ['work', items],
    ['asked', prompts]
  ] as const) {
    const out = pack(name, [], rows);
    assert.ok(out.some((l) => l.includes('Task number 0.')));
    assert.ok(out.some((l) => l.includes('Task number 1.')));
    assert.ok(out.some((l) => l.includes('Task number 51.')));
    assert.equal(out.filter((l) => l.startsWith('-')).length, name === 'work' ? 5 : 12);
    if (name === 'asked') assert.ok(out.every((l) => /\[M\d+\]$/.test(l)));
  }
});

test('a single remark in a recurring group never reaches the opening, choices or close', async () => {
  const { writerEvidence } = await import('#lib/server/reveal/writer-evidence.ts');
  const { bookends, PORTRAIT_SYSTEM } = await import('#lib/server/reveal/write.ts');
  const quote = 'Try a blue kite at the picnic';
  const packs = lines();
  const input = writerEvidence({
    profile: ['99% code'],
    packs: [
      {
        id: 'work',
        kind: 'pattern',
        angle: 'Projects',
        lines: packs.filter((l) => l.pack === 'work'),
        chars: 1
      },
      {
        id: 'steady',
        kind: 'pattern',
        angle: 'Interests',
        lines: packs.filter((l) => l.pack === 'steady'),
        chars: 1
      },
      {
        id: 'people',
        kind: 'pattern',
        angle: 'People',
        chars: 1,
        lines: [
          { text: '### Group chat [G1] across nine weeks', scope: 'context' },
          {
            text: quote,
            passage: { head: '1 Oct, user', passage: quote, mine: true, message: true }
          },
          { text: '### Ari [P1] across five weeks', scope: 'subject' }
        ]
      },
      {
        id: 'night',
        kind: 'pattern',
        angle: 'Rhythms',
        chars: 1,
        lines: [
          { text: 'Active late across five weeks', scope: 'subject' },
          ...Array.from({ length: 50 }, () => ({ text: 'One quiet evening' }))
        ]
      }
    ],
    chars: 1,
    withheld: [],
    ms: { scan: 0, build: 0 },
    scanned: 0,
    cites: {},
    momentTags: []
  });
  assert.doesNotMatch(PORTRAIT_SYSTEM, /This Mac mostly shows your work/);
  const story = JSON.stringify(packsParts(input.portrait));
  assert.doesNotMatch(story, /kite|99% code|One quiet evening/);
  assert.doesNotMatch(JSON.stringify(packsParts(input.roles)), /kite/);
  assert.match(story, /Ari.*Sourdough.*Active late.*lantern/is);
  assert.equal(input.portrait.packs.find((p) => p.id === 'night')?.lines.length, 1);
  assert.equal(input.refs.get(1), 'context');
  assert.ok(!input.leads.has(1));
  assert.match(PORTRAIT_SYSTEM, /No spoken timelines/);
  assert.doesNotMatch(PORTRAIT_SYSTEM, /Say when with the dates|each with its own dates/);
  const [person, interest] = [...input.leads];
  const o = {
    open: 'You fly kites.',
    lead: 1,
    close: 'See you soon.',
    suggestions: [
      { ref: 1, text: 'Fly a kite' },
      { ref: person, text: 'See Ari' },
      { ref: interest, text: 'Make bread' },
      { ref: interest, text: 'Bake again' }
    ]
  };
  assert.equal(bookends(o, input.leads).opener, null);
  assert.deepEqual(
    bookends({ ...o, lead: person, open: 'You stay in touch with Ari.' }, input.leads).focus
      .options,
    ['Make bread']
  );
  assert.equal(bookends(o, new Set()).opener, null);
});

test('one anecdote cannot borrow confidence from a project or be recycled in the Mirror', async () => {
  const { checkClaims } = await import('#lib/server/reveal/write.ts');
  const claim = (subject: string, ...refs: number[]) => ({
    spoken: subject,
    subject,
    confidence: 'high' as const,
    because: refs.map((ref) => ({
      ref,
      source: ref === 3 ? ('git' as const) : ('messages' as const),
      when: '1 Oct',
      detail: subject
    }))
  });
  const chapters = [
    {
      id: 'people',
      title: 'Kites',
      opener: 'You fly kites.',
      opener_rests_on: [1],
      truths: [
        claim('Love of kites', 1, 2),
        claim('Teaching with examples', 2, 3),
        claim('Unknown', 99)
      ]
    },
    {
      id: 'work',
      title: 'Projects',
      opener: 'You make tools.',
      opener_rests_on: [2],
      truths: [claim('Repurposed advice', 2, 3), claim('Making tools', 3)]
    },
    {
      id: 'mirror',
      title: 'Mirror',
      opener: 'A pattern',
      opener_rests_on: [1],
      truths: [
        claim('Wind and code', 3, 5),
        claim('One project twice', 3, 3),
        claim('Helping others', 3, 4)
      ]
    }
  ];
  const checked = checkClaims(
    {
      chapters,
      headline: [{ sentence: 'Kites', rests_on: ['people-1', 'work-2'] }],
      focus: { ask: 'Next?', options: [] },
      close: 'Bye.'
    },
    new Set(),
    new Set(),
    new Map([
      [1, 'context'],
      [2, 'example'],
      [3, 'subject'],
      [4, 'subject'],
      [5, 'example']
    ])
  );
  assert.deepEqual(
    checked.chapters.flatMap((c) => c.truths.map((t) => [t.subject, t.confidence])),
    [
      ['Teaching with examples', 'medium'],
      ['Making tools', 'high'],
      ['Helping others', 'high']
    ]
  );
  assert.doesNotMatch(checked.chapters[0].opener, /kite/);
  assert.deepEqual(checked.headline, []);
});
