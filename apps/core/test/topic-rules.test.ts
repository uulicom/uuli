// The topics Uuli finds: the topic stage, the topics a whole run finds, when a topic ends, and
// typed turns and page visits. A rule of the user's own hides no topic and keeps no site out: it
// is a topic their AI applies to what it writes for someone
// (docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md). Every scanner here is a test
// one and every site is made up.
import '../../../packages/platform/test/mac-fixtures.ts';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import type {
  AccessChoice,
  DeepChoice,
  GuardDecision,
  RawItem,
  RunEvent,
  SourceKind,
  Topic
} from '@uuli/contract';
import { execFileSync } from 'node:child_process';
import { emptyMemory, useThrowawayHome } from './home.ts';
import type { Scanner } from '@uuli/funnel';
import type { NodeRow } from '@uuli/memory';
import { axis, sameVector } from './fake-embed.ts';

const dir = useThrowawayHome('topic-rules', { scan: true, tmp: true });
const home = join(dir, 'home');
// The run reads the login shell's PATH; `true` prints nothing, so no login shell starts.
process.env.SHELL = '/usr/bin/true';

const { itemId } = await import('@uuli/funnel');
const { memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
const { scanAll } = await import('#lib/server/sources/scan.ts');
const { runTopicStage, topicsBeforeDoor } = await import('#lib/server/topics-stage.ts');
const { forgetRuns, startRun, revealBusy, discoverTopics } =
  await import('#lib/server/pipeline.ts');
const { decide, TURN_SEP } = await import('@uuli/funnel');
const { topicEntityEdges, topicText } = await import('#lib/server/topics-stage.ts');
const { findTopics: engine } = await import('@uuli/topics');
type TopicInput = import('#lib/server/topics-stage.ts').TopicInput;
const { formTopics } = await import('#lib/server/truth/findings.ts');
const { notRight } = await import('#lib/server/truth/bind.ts');
const { TOPIC_TEXT_SWITCH } = await import('#lib/server/sources/index.ts');
const { recall } = await import('../src/lib/server/recall/index.ts');
const { openGate } = await import('../src/lib/server/gate/index.ts');
const { GUESS_MARK } = await import('../src/lib/server/picture/guess.ts');

// The futsal topic's sentence gets one vector and everything else another.
before(() =>
  useEmbedder(async (texts) =>
    texts.map((t) => (t.startsWith('futsal, league') ? axis(0) : axis(1)))
  )
);
after(() => useEmbedder(null));

const NOW = new Date();

const page = (site: string, n: number, about: string): RawItem => ({
  source: 'browser',
  kind: 'page',
  key: `https://${site}/${about}-${n}`,
  label: `${about} ${n}`,
  text: `${about} ${n}, read on ${site}`,
  body: `${about} ${n}`,
  facts: { site },
  weight: 1
});

// Eight league pages on the league's own site, and one futsal video among three on a video site.
const leaguePages = Array.from({ length: 8 }, (_, n) => page('pdxfutsal.org', n, 'futsal league'));
const videoPages = [
  page('vidtube.example', 1, 'futsal highlights'),
  page('vidtube.example', 2, 'sourdough starter'),
  page('vidtube.example', 3, 'portuguese lesson')
];
const bodies = [...leaguePages, ...videoPages];

/** A stand-in for the topic engine: one futsal topic of every input about futsal. */
const findFutsal = async (inputs: { id: string; label: string }[]): Promise<Topic[]> => {
  const members = inputs.filter((i) => i.label.startsWith('futsal')).map((i) => i.id);
  if (!members.length) return [];
  return [
    {
      id: 'futsal',
      sources: ['browser'],
      kinds: ['page'],
      size: members.length,
      weight: members.length,
      keywords: ['futsal', 'league', 'pdx', 'goals'],
      examples: ['futsal league 1'],
      months: {},
      hours: {},
      members
    }
  ];
};

const keepAll = () => ({ action: 'keep' as const });

test('a topic is named to the AI once and kept shown with its sites', async () => {
  const stage = await runTopicStage(
    bodies,
    bodies.map((b) => itemId(b)),
    keepAll,
    findFutsal,
    [],
    new Map(),
    NOW
  );
  assert.deepEqual(
    stage.topics.map((t) => t.id),
    ['futsal']
  );
  assert.equal(stage.nodes.length, 1);
  assert.ok(!stage.nodes[0].hidden);
  // One of the video site's three pages is in the topic, too few to take the site with it.
  assert.deepEqual(JSON.parse(String(stage.nodes[0].facts?.sites)), ['pdxfutsal.org']);
});

test('searches and pages clustered in two calls never share a topic id', async () => {
  // The engine names a topic by its top keywords, so the search call and the page call each name
  // their futsal topic the same: one id would write the second node over the first.
  const searches = Array.from({ length: 8 }, (_, n): RawItem => ({
    source: 'browser',
    kind: 'search',
    key: `futsal league search ${n}`,
    label: `futsal league search ${n}`,
    text: `Searched for futsal league search ${n}`,
    body: `futsal league search ${n}`,
    weight: 1
  }));
  const items = [...searches, ...leaguePages];
  const stage = await runTopicStage(
    items,
    items.map((b) => itemId(b)),
    keepAll,
    findFutsal,
    [],
    new Map(),
    NOW
  );
  assert.deepEqual(
    stage.topics.map((t) => t.id),
    ['futsal', 'futsal-2'],
    'the search topic keeps its id and the page topic gets its own'
  );
  assert.deepEqual(
    stage.nodes.map((n) => n.id),
    ['t:futsal', 't:futsal-2']
  );
});

/** Every topic claim, by its topic's id. */
const topicClaims = async () =>
  (await (await memory()).claims({ sources: ['uuli.topics'] })).map((c) => ({
    id: c.subject.slice('topic:'.length),
    keywords: c.keys ?? []
  }));

/** Takes every topic claim, so a test starts with none. */
const noTopicClaims = async () => {
  const mem = await memory();
  await mem.deleteClaims((await mem.claims({ sources: ['uuli.topics'] })).map((c) => c.id));
};

describe('the topics a whole run finds', () => {
  // The topics a whole run finds, read from what the run leaves in memory. The browser scanner
  // reads a made-up Chrome history in a made-up home, with a fake embedder and no AI. Every site
  // and title is made up.
  before(emptyMemory);

  // Three made-up interests, eight page titles each. The pond and mudflat pages are on one site and
  // share a word, so their topics share two of their top three words (the site's name is one), and
  // a topic formed from one counts as formed from the other. The lantern pages share nothing.
  const POND = { site: 'marshfern.example', words: 'Quillwort pond' };
  const MUDFLAT = { site: 'marshfern.example', words: 'Quillwort mudflat' };
  const LANTERN = { site: 'brassworks.example', words: 'Lantern wick repair' };
  // Read only in a later run.
  const KITE = { site: 'kitefold.example', words: 'Kite spar splicing' };

  // Every body of one interest gets that interest's vector, so the three cluster apart.
  function vectorOf(text: string): number[] {
    const t = text.toLowerCase();
    if (t.startsWith('into ')) return axis(5);
    if (t.includes('for example:')) return t.includes('pond') ? axis(0) : axis(6);
    if (t.includes('pond')) return axis(2);
    if (t.includes('mudflat')) return axis(3);
    if (t.includes('lantern')) return axis(4);
    if (t.includes('kite')) return axis(7);
    return axis(1);
  }
  before(() => useEmbedder(async (texts) => texts.map(vectorOf)));

  const chromiumTime = (d: Date) => (Math.floor(d.getTime() / 1000) + 11_644_473_600) * 1_000_000;

  /**
   * Chrome's History in the made-up home: each interest's eight pages, a day apart. Without the
   * searches table it is a history as a Chromium fork or an old profile keeps it.
   */
  function chromeHistory(
    now: Date,
    { searchesTable }: { searchesTable: boolean },
    interests = [POND, MUDFLAT, LANTERN]
  ): void {
    const profile = join(home, 'Library', 'Application Support', 'Google', 'Chrome', 'Default');
    rmSync(profile, { recursive: true, force: true });
    mkdirSync(profile, { recursive: true });
    const pages = interests.flatMap(({ site, words }) =>
      Array.from({ length: 8 }, (_, n) => ({
        url: `https://${site}/${words.split(' ')[1].toLowerCase()}-${n + 1}`,
        title: `${words} notes part ${n + 1}`,
        at: new Date(now.getTime() - (n + 1) * 86_400_000)
      }))
    );
    execFileSync('/usr/bin/sqlite3', [
      join(profile, 'History'),
      [
        'create table urls (id integer primary key, url text, title text, visit_count integer, last_visit_time integer);',
        'create table visits (id integer primary key, url integer, visit_time integer, visit_duration integer);',
        // Every Chrome History has this table; a fork or an old profile may not.
        ...(searchesTable
          ? [
              'create table keyword_search_terms (keyword_id integer, url_id integer, term text, normalized_term text);'
            ]
          : []),
        ...pages.flatMap((p, i) => [
          `insert into urls (id, url, title) values (${i + 1}, '${p.url}', '${p.title}');`,
          `insert into visits (url, visit_time) values (${i + 1}, ${chromiumTime(p.at)});`
        ])
      ].join('\n')
    ]);
  }

  const ACCESS: AccessChoice = {
    sources: { browser: true },
    folders: [],
    deep: { documents: false, searches: true, aiPrompts: false, fullDisk: false, messages: false }
  };

  /** One whole run with no AI; settles when it ends and fails on an error event. */
  async function runOnce(
    history = { searchesTable: true },
    interests?: (typeof POND)[]
  ): Promise<void> {
    const now = new Date();
    chromeHistory(now, history, interests);
    const run = startRun(ACCESS, { now });
    assert.equal(revealBusy(), true);
    const events = await new Promise<RunEvent[]>((resolve) => {
      const end = () => resolve(run.events);
      if (run.done) return end();
      run.listeners.add((e) => {
        if ((e.type === 'stage' && e.stage === 'done') || e.type === 'error') end();
      });
    });
    assert.equal(revealBusy(), false);
    forgetRuns();
    assert.deepEqual(
      events.filter((e) => e.type === 'error'),
      []
    );
  }

  /** What the run shows: each topic by its keywords, and each site. */
  async function shown() {
    const mem = await memory();
    return {
      topics: (await mem.nodes({ type: 'topic' }))
        .map((n) => [...n.tokens].sort().join(' '))
        .sort(),
      sites: (await mem.nodes({ type: 'item' }))
        .filter((n) => n.kind === 'domain')
        .map((n) => n.key)
        .sort()
    };
  }

  /** The interests the topic claims hold, each by its keywords, of every status. */
  async function topicsHeld(): Promise<string[]> {
    return (await topicClaims()).map((t) => [...t.keywords].sort().join(' ')).sort();
  }

  beforeEach(async () => {
    forgetRuns();
    const mem = await memory();
    await mem.resetGathered();
    for (const g of await mem.guardrails()) await mem.deleteGuardrail(g.id);
    await noTopicClaims();
  });

  test('a run with no rule shows every topic and site, and forms a topic claim from each', async () => {
    await runOnce();
    const { topics, sites } = await shown();
    assert.equal(topics.length, 3, `three topics: ${topics.join(' | ')}`);
    assert.deepEqual(sites, [LANTERN.site, POND.site].sort());
    const held = await topicsHeld();
    assert.equal(held.length, 3, `three topic claims: ${held.join(' | ')}`);
    // The pond and mudflat topics share two words, so each counts as formed from the other topic.
    const words = (w: string) => held.find((b) => b.includes(w))?.split(' ') ?? [];
    const shared = words('pond').filter((k) => words('mudflat').includes(k));
    assert.equal(shared.length, 2, `shared: ${shared.join(' ')}`);
  });

  test('a run on a Chromium history with no searches table reads it whole and shows every topic', async () => {
    await runOnce({ searchesTable: false });
    const { topics } = await shown();
    assert.equal(topics.length, 3, `three topics: ${topics.join(' | ')}`);
  });

  // A Safari history this process may not read, as on a Mac without Full Disk Access: the browser
  // read ends partial. docs/decisions/2026-12-08_topics-on-every-run.md
  const safari = join(home, 'Library', 'Safari', 'History.db');
  function safariRefused(on: boolean): void {
    rmSync(join(safari, '..'), { recursive: true, force: true });
    if (!on) return;
    mkdirSync(join(safari, '..'), { recursive: true });
    writeFileSync(safari, 'not readable');
    chmodSync(safari, 0o000);
  }
  afterEach(() => safariRefused(false));

  test('a first run whose browser was read only in part still finds every topic', async () => {
    safariRefused(true);
    await runOnce();
    const { topics } = await shown();
    assert.equal(topics.length, 3, `three topics: ${topics.join(' | ')}`);
    assert.equal((await topicsHeld()).length, 3);
  });

  test('a part read adds its topics beside the old ones and ends none; a whole read replaces them', async () => {
    await runOnce();
    assert.equal((await shown()).topics.length, 3);
    const standing = async () =>
      (await (await memory()).claims({ sources: ['uuli.topics'] })).filter(
        (c) => c.status === 'standing' && !c.validTo
      ).length;
    assert.equal(await standing(), 3);

    // No pond pages now and new kite pages, read in part: the kite topic is added, and the pond
    // topic, which may only be unread, is kept.
    safariRefused(true);
    await runOnce(undefined, [MUDFLAT, LANTERN, KITE]);
    const part = (await shown()).topics;
    assert.equal(part.length, 4, `three kept and one new: ${part.join(' | ')}`);
    assert.ok(part.some((t) => t.includes('kite')));
    assert.ok(part.some((t) => t.includes('pond')));
    assert.equal(await standing(), 4, 'no topic ended on a part read');

    // Read whole: the topics are this run's alone, and the pond topic, not formed again, ends.
    safariRefused(false);
    await runOnce(undefined, [MUDFLAT, LANTERN, KITE]);
    const whole = (await shown()).topics;
    assert.equal(whole.length, 3, `the mudflat, lantern and kite topics: ${whole.join(' | ')}`);
    assert.ok(!whole.some((t) => t.includes('pond')));
    assert.equal(await standing(), 3, 'the pond topic ended');
  });
});

describe('when a topic ends', () => {
  before(emptyMemory);

  // Every text one direction, but the clay hobby and the question about it share their own, so a
  // question's meaning search finds clay among the many topic claims the switch cases write.
  const NEAR_CLAY = /clay|lately/i;
  before(() =>
    useEmbedder(async (texts) =>
      texts.map((t) => Array.from({ length: 384 }, (_, d) => +(d === (NEAR_CLAY.test(t) ? 1 : 0))))
    )
  );

  const MAY = new Date('2026-05-12T00:00:00.000Z');
  const NOVEMBER = new Date('2026-11-19T00:00:00.000Z');
  // Mid-month, so the month a line names is the same in every time zone.
  const LAST_SEEN = '2026-05-10T12:00:00.000Z';
  /** Seen days before the November pass, so the quiet-for-60-days rule does not end it. */
  const STILL_SEEN = '2026-11-15T12:00:00.000Z';

  /** A topic node as the topic stage stores it, seen from March to `last`. */
  function topic(tokens: string[], sources: string, last = LAST_SEEN): NodeRow {
    return {
      id: `t:${tokens[0]}`,
      type: 'topic',
      source: null,
      kind: null,
      key: null,
      label: tokens.join(', '),
      text: '',
      bucket: null,
      weight: 4,
      at: null,
      tokens,
      fingerprint: null,
      hidden: false,
      category: null,
      facts: { first: '2026-03-10T12:00:00.000Z', last, sources }
    } as NodeRow;
  }

  /** One topics pass, as the pipeline writes it: the sources whose scan finished, then the claims. */
  async function pass(topics: NodeRow[], now: Date, done: string[]): Promise<void> {
    await formTopics(topics, now, new Set(done));
  }

  /** The topic a pass formed for this node, by its subject. */
  async function formedFor(node: NodeRow): Promise<string | undefined> {
    const all = await (await memory()).claims({ sources: ['uuli.topics'] });
    return all.find((c) => c.text === `Into ${node.label}`)?.subject;
  }

  /** Where a topic stands: heard while it stands, ended, or corrected once the user replaced it. */
  async function statusOf(subject: string): Promise<string | undefined> {
    const chain = await (await memory()).claims({ subjects: [subject], sources: ['uuli.topics'] });
    const s = chain.at(-1)?.status;
    return s === 'standing' ? 'heard' : s === 'superseded' ? 'corrected' : s;
  }

  // Every source a run could read, and the ones a person who chose neither Messages nor Calendar
  // gets back as done.
  const ALL = ['apps', 'browser', 'files', 'git', 'agents', 'messages', 'calendar'];
  const WITHOUT_CHATS = ALL.filter((s) => s !== 'messages' && s !== 'calendar');

  interface State {
    name: string;
    /** Each state uses its own words, so the topics other states left share none of them. */
    may: NodeRow;
    november: NodeRow[];
    done: string[];
    correctFirst?: boolean;
    /** Where it stands after the November pass; an ended claim carries no end date of its own. */
    expected: string;
  }

  const clay = topic(['clay', 'wheel', 'glaze'], 'browser');
  const STATES: State[] = [
    {
      name: 'a topic that still forms stays heard',
      may: topic(['kite', 'string', 'wind'], 'browser'),
      november: [topic(['kite', 'string', 'wind'], 'browser', STILL_SEEN)],
      done: ALL,
      expected: 'heard'
    },
    {
      name: 'a topic whose top keyword shifts by one keeps its id and stays heard',
      may: topic(['sourdough', 'starter', 'crumb'], 'browser'),
      november: [topic(['sourdough', 'starter', 'levain'], 'browser', STILL_SEEN)],
      done: ALL,
      expected: 'heard'
    },
    {
      name: 'a topic that no longer forms, with its sources read, ends on its last evidence date',
      may: clay,
      november: [],
      done: ALL,
      expected: 'ended'
    },
    {
      name: 'a corrected topic that no longer forms stays corrected',
      may: topic(['chess', 'opening', 'gambit'], 'browser'),
      november: [],
      done: ALL,
      correctFirst: true,
      expected: 'corrected'
    },
    {
      name: 'a topic that no longer forms while a source its evidence came from failed stays heard',
      may: topic(['violin', 'bow', 'rosin'], 'browser, files'),
      november: [],
      done: ALL.filter((s) => s !== 'files'),
      expected: 'heard'
    },
    {
      name: 'a topic that no longer forms ends when Messages and Calendar were never chosen',
      may: topic(['birding', 'heron', 'binoculars'], 'browser, git'),
      november: [],
      done: WITHOUT_CHATS,
      expected: 'ended'
    }
  ];

  for (const s of STATES) {
    test(`after a topics pass: ${s.name}`, async () => {
      const mem = await memory();
      await pass([s.may], MAY, ALL);
      const held = await formedFor(s.may);
      assert.ok(held, 'the May pass wrote the topic claim');
      if (s.correctFirst) {
        const [claim] = await mem.claims({ subjects: [held], statuses: ['standing'] });
        await notRight(claim.id, { words: 'I never played' });
      }

      await pass(s.november, NOVEMBER, s.done);
      assert.equal(await statusOf(held), s.expected);
    });
  }

  // A deep switch turned off: its source's scan still finishes, on names and counts, but a topic
  // built from its text was not looked for, so a topic resting on that source does not end.

  /** The topic-text switches, and git, which has none: each read by a test scanner that finds nothing. */
  const SWITCHED = Object.entries(TOPIC_TEXT_SWITCH) as [SourceKind, keyof DeepChoice][];
  const SCANNED: SourceKind[] = [...SWITCHED.map(([source]) => source), 'git'];
  const NOTHING: Partial<Record<SourceKind, Scanner>> = Object.fromEntries(
    SCANNED.map((kind) => [kind, { kind, label: kind, reads: 'test', run: async () => [] }])
  );
  const DECEMBER = new Date('2026-12-19T00:00:00.000Z');

  /**
   * One run's topics pass as the pipeline makes it: a scan of the chosen sources with every deep
   * switch on except `off`, then the topics it formed, ended against what the scan read in full.
   */
  async function scanPass(topics: NodeRow[], now: Date, off?: keyof DeepChoice): Promise<void> {
    const choice: AccessChoice = {
      sources: Object.fromEntries(SCANNED.map((k) => [k, true])),
      folders: [],
      deep: {
        documents: off !== 'documents',
        searches: off !== 'searches',
        aiPrompts: off !== 'aiPrompts',
        fullDisk: false
      }
    };
    const scan = await scanAll(choice, { now, onProgress: () => {}, scanners: NOTHING });
    await formTopics(topics, now, scan.readInFull);
  }

  type Ending = 'ended' | 'heard';
  const ENDED: Ending = 'ended';
  const HEARD: Ending = 'heard';

  interface SwitchState {
    name: string;
    /** Another source the May topic rests on, besides the switched one. */
    alsoFrom?: SourceKind;
    /** Each later pass, which forms no topic: whether the switch is off, and the topic after it. */
    passes: { off: boolean; now: Date; expected: Ending }[];
  }

  const SWITCH_STATES: SwitchState[] = [
    {
      name: 'on, with the topic gone, it ends',
      passes: [{ off: false, now: NOVEMBER, expected: ENDED }]
    },
    {
      name: 'off, it stays heard',
      passes: [{ off: true, now: NOVEMBER, expected: HEARD }]
    },
    {
      name: 'off, it stays heard, and on again with the topic gone, it ends',
      passes: [
        { off: true, now: NOVEMBER, expected: HEARD },
        { off: false, now: DECEMBER, expected: ENDED }
      ]
    },
    {
      name: 'off, for a topic that also rests on git, it stays heard',
      alsoFrom: 'git',
      passes: [{ off: true, now: NOVEMBER, expected: HEARD }]
    }
  ];

  test('the switches that gate text for topics are Documents, Searches and pages, and AI prompts', () => {
    assert.deepEqual(TOPIC_TEXT_SWITCH, {
      files: 'documents',
      browser: 'searches',
      agents: 'aiPrompts'
    });
  });

  for (const [source, sw] of SWITCHED)
    SWITCH_STATES.forEach((s, i) => {
      test(`with the ${sw} switch, a topic from ${source} that no longer forms: ${s.name}`, async () => {
        // Words of this switch and state alone, so no other topic continues or is continued by it.
        const words = ['a', 'b', 'c'].map((w) => `${sw}${i}${w}`);
        const may = topic(words, [source, s.alsoFrom].filter(Boolean).join(', '));
        await scanPass([may], MAY);
        const held = await formedFor(may);
        assert.ok(held, 'the May pass wrote the topic claim');
        assert.equal(await statusOf(held), 'heard');

        for (const p of s.passes) {
          await scanPass([], p.now, p.off ? sw : undefined);
          assert.equal(await statusOf(held), p.expected);
        }
      });
    });

  test('an ended hobby reaches the AI with when it ended, only when asked about time', async () => {
    const clay = (r: Awaited<ReturnType<typeof recall>>) =>
      r.evidence.map((e) => e.text).filter((t) => t.startsWith('Into clay, wheel, glaze'));
    const whoAmI = await recall(
      { purpose: 'mcp:who_am_i', budget: 6000 },
      { gate: await openGate('mcp:who_am_i'), now: NOVEMBER }
    );
    assert.deepEqual(clay(whoAmI), []);
    const lately = await recall(
      {
        question: 'What have I been into lately?',
        purpose: 'chat',
        budget: 6000,
        // The window the caller gives for "lately": the 30 days before.
        when: {
          from: new Date(NOVEMBER.getTime() - 30 * 86_400_000).toISOString(),
          to: NOVEMBER.toISOString()
        }
      },
      { gate: await openGate('chat'), now: NOVEMBER }
    );
    // The claim ended when its topic did; the truth layer keeps that it no longer holds.
    assert.deepEqual(clay(lately), [
      `Into clay, wheel, glaze (since March 2026, no longer true) ${GUESS_MARK}`
    ]);
  });
});

describe('typed turns and page visits in the topic stage', () => {
  // A session of typed turns is one item, and the topic stage gives each turn its own input, judged
  // on its own: one turn the check catches is held back and the rest of the session stays. A page's
  // visit times reach its topic's months and peak hour. Over a stand-in embedder; every turn and
  // page is made up.
  before(emptyMemory);

  before(() => useEmbedder(sameVector));

  /** A stand-in for the secrets check: it drops the one turn that names the lawsuit. */
  const judge = (item: RawItem): GuardDecision =>
    item.body?.includes('lawsuit')
      ? { action: 'drop', category: 'credentials' }
      : { action: 'keep' };

  const turns = Array.from({ length: 10 }, (_, n) =>
    n === 6
      ? 'Draft my reply about the lawsuit with the landlord'
      : `Plan kiln firing number ${n} for glazes`
  );
  const session: RawItem = {
    source: 'agents',
    kind: 'prompt',
    key: 'claude:s1',
    label: 'Claude Code session in tidewick, 17 Nov',
    text: 'A Claude Code session in tidewick on 17 Nov.',
    weight: 1,
    at: '2026-11-17T10:00:00.000Z',
    facts: { project: 'tidewick', cli: 'claude', turns: 10, prs: 0 },
    body: turns.join(TURN_SEP)
  };

  test('each turn is its own topic input, judged on its own', async () => {
    const id = itemId(session);
    let given: TopicInput[] = [];
    // One topic of every input it is given, as the engine would make of ten turns on one subject.
    const findTopics = async (inputs: TopicInput[]): Promise<Topic[]> => {
      given = inputs;
      return [
        {
          id: 'kiln',
          sources: ['agents'],
          kinds: ['prompt'],
          size: inputs.length,
          weight: inputs.length,
          keywords: ['kiln', 'firing', 'glazes'],
          examples: [session.label],
          months: {},
          hours: {},
          members: inputs.map((i) => i.id)
        }
      ];
    };
    const withheld = new Map<string, number>();
    const stage = await runTopicStage([session], [id], judge, findTopics, [], withheld, NOW);

    assert.equal(given.length, 9);
    assert.deepEqual(
      given.map((i) => i.id),
      [0, 1, 2, 3, 4, 5, 7, 8, 9].map((n) => `${id}#${n}`)
    );
    assert.ok(given.every((i) => !i.body.includes(TURN_SEP)));
    assert.ok(!given.some((i) => i.body.includes('lawsuit')));
    assert.equal(
      [...withheld.values()].reduce((a, b) => a + b, 0),
      1
    );
    assert.deepEqual(stage.topics[0]?.members, [id], 'the topic names the session item once');
    const edges = topicEntityEdges(stage.nodes, new Set(['kiln', id]));
    assert.ok(edges.length > 0);
    assert.ok(!edges.some((e) => e.from === id || e.to === id || e.to === `e:${id}`));
  });

  test("a page's every visit reaches its topic's months and peak hour", async () => {
    // Eight pages, each read three times one March morning and last on a November night.
    const pages: RawItem[] = Array.from({ length: 8 }, (_, n) => ({
      source: 'browser',
      kind: 'page',
      key: `kilns.example:${n}`,
      label: `Kiln firing schedule part ${n}`,
      text: 'A page on kilns.example, visited 4 times in 180 days.',
      weight: 4,
      at: new Date(2026, 10, 20, 22, 15).toISOString(),
      facts: { site: 'kilns.example', visits: 4, 'm2026-03': 3, 'm2026-11': 1, h09: 3, h22: 1 },
      body: `Kiln firing schedule part ${n} (kilns.example)`
    }));
    const one = async (texts: string[]) =>
      texts.map(() => Array.from({ length: 16 }, (_, d) => (d === 0 ? 1 : 0)));
    const stage = await runTopicStage(
      pages,
      pages.map((p) => itemId(p)),
      (item) => decide(item, []),
      (inputs, opts) => engine(inputs, { ...opts, embed: one }),
      [],
      new Map(),
      NOW
    );
    const facts = stage.nodes[0]?.facts;
    assert.ok(facts, 'the eight pages make one topic');
    assert.deepEqual(JSON.parse(String(facts.months)), { '2026-03': 24, '2026-11': 8 });
    assert.equal(facts.peakHour, 'h09');
  });

  test('a topic with no example is said by its keywords, size and kinds alone', () => {
    const messages: Topic = {
      id: 'kiln',
      sources: ['messages'],
      kinds: ['message'],
      size: 9,
      weight: 9,
      keywords: ['kiln', 'firing', 'glazes'],
      examples: [],
      months: {},
      hours: {},
      members: []
    };
    assert.equal(topicText(messages), 'kiln, firing, glazes. 9 messages.');
    assert.equal(
      topicText({ ...messages, examples: ['Kiln firing schedule'] }),
      'kiln, firing, glazes. 9 messages. For example: Kiln firing schedule'
    );
  });

  test("the stage hands the run's own clock to the topic engine, for searches and pages alike", async () => {
    const searches = Array.from({ length: 8 }, (_, n): RawItem => ({
      source: 'browser',
      kind: 'search',
      key: `kiln glaze search ${n}`,
      label: `kiln glaze search ${n}`,
      text: `Searched for kiln glaze search ${n}`,
      body: `kiln glaze search ${n}`,
      weight: 1
    }));
    const items = [...searches, ...leaguePages];
    // A run's clock that is not the wall clock, as the persona eval's first pass runs at a past day.
    const runClock = new Date(2026, 2, 14, 9);
    const given: (Date | undefined)[] = [];
    await runTopicStage(
      items,
      items.map((b) => itemId(b)),
      keepAll,
      async (_inputs, opts) => {
        given.push(opts?.now);
        return [];
      },
      [],
      new Map(),
      runClock
    );
    assert.deepEqual(given, [runClock, runClock]);
  });
});

test('a failed topic engine skips topic replacement and lets the guarded scan continue', async () => {
  let called = false;
  const stage = await discoverTopics(
    bodies,
    async () => {
      called = true;
      throw new Error('synthetic topic failure');
    },
    NOW
  );
  assert.ok(called);
  assert.equal(stage, undefined);
});
