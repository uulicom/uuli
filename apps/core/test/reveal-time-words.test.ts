// What the reveal's AI is handed about time: today's date, each search example with its own date,
// and every commit count with the days its commits span, so no "yesterday" or "in 90 days" rests
// on a date the AI was never given. Every name and repo is made up.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import type { AgentChoice, RawItem, Topic, UuliEvent } from '@uuli/contract';
import { wordsFor } from '#lib/platform.ts';
import { readHeroes } from '#lib/reveal/sources.ts';
import { todayLine } from '#lib/server/today.ts';

// A throwaway memory and login home, set before any module that reads them loads.
const dir = mkdtempSync(join(tmpdir(), 'uuli-reveal-time-words-'));
const realHome = process.env.HOME;
process.env.HOME = join(dir, 'login');
process.env.UULI_HOME = join(dir, 'uuli');
process.env.UULI_NO_WATCH = '1';
// A run scans this empty made-up home, never the developer's.
process.env.UULI_SCAN_HOME = process.env.HOME;
mkdirSync(process.env.UULI_HOME, { recursive: true });
mkdirSync(process.env.HOME, { recursive: true });
after(() => {
  if (realHome === undefined) delete process.env.HOME;
  else process.env.HOME = realHome;
  rmSync(dir, { recursive: true, force: true });
});

const { memory } = await import('@uuli/memory');
// Memory is opened before any test freezes the clock and closed after the last, so the file exits on
// its own: without this the run passed every test and then never ended, with a promise pending.
before(async () => {
  await (await memory()).mergeSetting('access', { aiReadsText: true });
});
after(async () => (await memory()).close());
const { useEmbedder } = await import('@uuli/models');
useEmbedder(async (texts) =>
  texts.map((_, i) => Array.from({ length: 384 }, (_, d) => (d === i % 384 ? 1 : 0)))
);
const { findTopics } = await import('@uuli/topics');
const { agentReveal, localReveal, revealPrompt, summarize } = await import('#lib/server/think.ts');
const { startRun } = await import('#lib/server/pipeline.ts');
const { itemId } = await import('@uuli/funnel');
const { useCliRunner } = await import('#lib/server/ai/run.ts');
const { fakeCli } = await import('./fake-cli.ts');
type Findings = import('#lib/server/think.ts').Findings;
type RunEvent = import('@uuli/contract').RunEvent;

// Local noon, so each date below is the same day in any time zone.
const NOW = new Date(2026, 10, 25, 12);
const DAY_MS = 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY_MS).toISOString();

function findings(over: Partial<Findings>): Findings {
  return {
    items: [],
    entities: [],
    withheld: [],
    credential: null,
    firstName: null,
    topics: [],
    ...over
  };
}

/** Three searches about one thing, one from 40 days back and one from yesterday. */
async function searchTopic(): Promise<Topic[]> {
  const searches = [
    { label: 'sourdough starter hydration', at: ago(40) },
    { label: 'sourdough starter feeding schedule', at: ago(10) },
    { label: 'sourdough starter smells sour', at: ago(1) }
  ].map((s, i) => ({
    id: `s${i}`,
    source: 'browser' as const,
    kind: 'search',
    label: s.label,
    body: s.label,
    at: s.at
  }));
  // Every search on one axis, so they form one topic; three is enough, as the topic stage asks.
  const embed = async (texts: string[]) =>
    texts.map(() => Array.from({ length: 16 }, (_, d) => (d === 0 ? 1 : 0)));
  return findTopics(searches, { embed, minSize: 3 });
}

/** The lines of the summary's search topics. */
const topicLines = (prompt: string) =>
  prompt.split('\n').filter((l) => l.startsWith('- id topic-'));

test("each search example carries its own date and the prompt carries today's", async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const topics = await searchTopic();
  assert.equal(topics.length, 1, 'the three searches make one topic');
  const prompt = await revealPrompt(summarize(findings({ topics })), NOW);

  assert.equal(prompt.split('\n')[0], todayLine(NOW));
  // The date and the clock time, never the zone, which would say where the user is.
  assert.match(
    prompt.split('\n')[0],
    /^Today: \w+day, \w+ \d{1,2}, \d{4},? (at )?\d{1,2}:\d\d [AP]M\. [^\d]*$/
  );
  const [line] = topicLines(prompt);
  assert.ok(line, prompt);
  assert.match(line, /"sourdough starter hydration" \(2026-10-16\)/);
  assert.match(line, /"sourdough starter smells sour" \(2026-11-24\)/);
  const examples = line.split(' | e.g. ')[1].split(' | by month')[0];
  const dated = examples.match(/"[^"]*" \(\d{4}-\d{2}-\d{2}\)/g) ?? [];
  assert.equal(dated.length, topics[0].examples.length, `an example without a date: ${examples}`);
});

const profileDir = join(dir, 'ai-login');
mkdirSync(profileDir, { recursive: true });
const agent: AgentChoice = { cli: 'claude', profileDir };

/** A run of the empty made-up home with `agent` at `now`, to its end; the reveal it made. */
async function runWith(choice: AgentChoice, now: Date) {
  const run = startRun({ aiReadsText: true, sources: {}, folders: [], agent: choice }, { now });
  const events = await new Promise<RunEvent[]>((resolve) => {
    const end = () => resolve(run.events);
    if (run.done) return end();
    run.listeners.add((e) => {
      if ((e.type === 'stage' && e.stage === 'done') || e.type === 'error') end();
    });
  });
  assert.ok(!events.some((e) => e.type === 'error'), JSON.stringify(events.at(-1)));
  const done = events.find((e) => e.type === 'reveal');
  assert.ok(done?.type === 'reveal', 'the run made a reveal');
  return done.reveal;
}

test("a run's reveal names the day of the run's own clock, not today's", async () => {
  // The eval runs months back, so a reveal dated by the wall clock would call old work recent.
  const past = new Date(2026, 7, 3, 12);
  const fake = fakeCli(() => ({
    value: { headline: 'Someone with a quiet Mac', observations: [], questions: [] }
  }));
  useCliRunner(fake.runner);
  try {
    await runWith(agent, past);
    // The fast reveal's calls and step 6's each open with the run's day.
    assert.ok(fake.runs.length >= 1, 'the AI got the reveal');
    for (const r of fake.runs) assert.equal(r.input.split('\n')[0], todayLine(past));
  } finally {
    useCliRunner(null);
  }
});

test('a topic found before examples had dates says each date is unknown', async () => {
  const [topic] = await searchTopic();
  const { exampleLast: _, ...older } = topic;
  const [line] = topicLines(await revealPrompt(summarize(findings({ topics: [older] })), NOW));
  assert.match(line, /"sourdough starter hydration" \(date unknown\)/);
  assert.doesNotMatch(line, /"[^"]*" \(\d{4}-/);
});

// The zone is read when Node starts, so each zone gets a Node of its own. Kiritimati is 14 hours
// ahead of UTC and Pago Pago 11 behind, so one of the two times is on another UTC day in each.
const STAGE = fileURLToPath(new URL('../src/lib/server/topics-stage.ts', import.meta.url));
const IN_ZONE = `
const { topicsSummary } = await import(process.argv[1]);
const late = new Date(2026, 10, 20, 23, 30).toISOString();
const early = new Date(2026, 10, 21, 0, 30).toISOString();
const topic = {
  id: 'topic-bread', sources: ['browser'], kinds: ['search'], size: 2, weight: 2,
  keywords: ['bread'], examples: ['late', 'early'], months: {}, hours: {}, members: [],
  first: late, last: early, exampleLast: { late, early }
};
process.stdout.write(topicsSummary([topic]), () => process.exit(0));
`;

for (const zone of ['Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
  test(`each date in the topics section is the user's own day, in ${zone}`, () => {
    // Without the test runner's channel, so the child prints its summary and nothing else; still
    // sandboxed, since that channel's variable was what kept it so.
    const { NODE_TEST_CONTEXT: _, ...env } = process.env;
    const summary = execFileSync(
      process.execPath,
      ['--input-type=module', '--eval', IN_ZONE, STAGE],
      { env: { ...env, UULI_SANDBOX: '1', TZ: zone }, encoding: 'utf8', timeout: 60_000 }
    );
    assert.match(summary, /"late" \(2026-11-20\)/, summary);
    assert.match(summary, /"early" \(2026-11-21\)/, summary);
    assert.match(summary, /\| last 2026-11-21 \|/, summary);
  });
}

// People reach the summary as years, so the two photos sit either side of a new year. The child
// builds an invented Photos library in its own zone (only the tables `readPeople` reads), in a
// temp home: the real library is never opened.
const PEOPLE = fileURLToPath(new URL('../src/lib/server/people.ts', import.meta.url));
const GATE = fileURLToPath(new URL('../src/lib/server/gate/index.ts', import.meta.url));
const PEOPLE_IN_ZONE = `
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
const [people, memoryUrl, gateModule] = process.argv.slice(1);
const db = join(process.env.UULI_SCAN_HOME, 'Pictures', 'Photos Library.photoslibrary', 'database');
mkdirSync(db, { recursive: true });
// Photos counts seconds from 2001-01-01.
const apple = (d) => d.getTime() / 1000 - 978307200;
execFileSync('/usr/bin/sqlite3', [join(db, 'Photos.sqlite'), \`
  create table ZPERSON (Z_PK integer, ZPERSONUUID text, ZFULLNAME text);
  create table ZASSET (Z_PK integer, ZDATECREATED real, ZTRASHEDSTATE integer);
  create table ZDETECTEDFACE (ZPERSONFORFACE integer, ZASSETFORFACE integer);
  insert into ZPERSON values (1, 'p-dana', 'Dana Reyes');
  insert into ZASSET values (1, \${apple(new Date(2024, 11, 31, 23, 30))}, 0),
                            (2, \${apple(new Date(2025, 0, 1, 0, 30))}, 0);
  insert into ZDETECTEDFACE values (1, 1), (1, 2);\`]);
const { readPeople, savePeopleSettings, sphereLines } = await import(people);
const { memory } = await import(memoryUrl);
await (await memory()).mergeSetting('access',{photos:true});
await savePeopleSettings({ about: { 'p-dana': { relationship: 'friend' } }, shareNames: false });
const [dana] = await readPeople();
const { openGate } = await import(gateModule);
const lines = await sphereLines(await openGate('reveal'));
await (await memory()).close();
process.stdout.write(JSON.stringify({ first: dana?.first, last: dana?.last, lines }), () =>
  process.exit(0)
);
`;

for (const zone of ['Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
  test(`a person's photo years are the user's own, either side of a new year, in ${zone}`, () => {
    const own = join(dir, `people-${zone.replace('/', '-')}`);
    const home = join(own, 'home');
    mkdirSync(join(own, 'uuli'), { recursive: true });
    mkdirSync(home, { recursive: true });
    // Without the test runner's channel, as above, and sandboxed.
    const { NODE_TEST_CONTEXT: _, ...env } = process.env;
    const out = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '--experimental-test-module-mocks',
        '--import',
        import.meta.resolve('../../../packages/platform/test/mac-fixtures.ts'),
        '--eval',
        PEOPLE_IN_ZONE,
        PEOPLE,
        import.meta.resolve('@uuli/memory'),
        GATE
      ],
      {
        env: {
          ...env,
          UULI_SANDBOX: '1',
          TZ: zone,
          HOME: home,
          UULI_SCAN_HOME: home,
          UULI_HOME: join(own, 'uuli')
        },
        encoding: 'utf8',
        timeout: 60_000
      }
    );
    const seen = JSON.parse(out);
    assert.equal(seen.first, '2024-12-31', out);
    assert.equal(seen.last, '2025-01-01', out);
    assert.equal(seen.lines.length, 1, out);
    assert.match(
      seen.lines[0],
      /^- contact \d+ \(your friend\): in 2 of your photos, 2024 to 2025$/,
      out
    );
  });
}

/** A repo item as the git scanner writes it: the facts in its order. */
function repo(label: string, commits: number, first: string, last: string): RawItem {
  return {
    source: 'git',
    kind: 'repo',
    key: `~/code/${label}`,
    label,
    text: `${label}: ${commits} commits by you from ${first} to ${last}, 1,000 lines changed, most in apps, docs.`,
    weight: commits,
    facts: {
      commits90d: commits,
      firstCommit: first,
      lastCommit: last,
      linesAdded90d: 900,
      linesRemoved90d: 100,
      topFolders: 'apps, docs'
    }
  };
}

const HOURS: RawItem = {
  source: 'git',
  kind: 'rhythm',
  key: 'git-hours',
  label: 'Commit hours',
  text: 'Your 20 commits from 2026-10-20 to 2026-11-20 peak at 01:00.',
  weight: 20,
  facts: { h00: 0, h01: 14, h14: 6 }
};

const TWO_REPOS = [
  repo('atlas', 12, '2026-11-02', '2026-11-20'),
  repo('harbour', 8, '2026-10-20', '2026-11-12'),
  HOURS
];

test('a repo line keeps its folders and adds its first commit', () => {
  const summary = summarize(findings({ items: TWO_REPOS }));
  const line = summary.split('\n').find((l) => l.startsWith('- atlas ('));
  assert.ok(line, summary);
  assert.match(line, /firstCommit=2026-11-02/);
  assert.match(line, /lastCommit=2026-11-20/);
  assert.match(line, /topFolders=apps, docs/);
});

test('the local reveal and the commit-hours line name the commit span', () => {
  const details = localReveal(findings({ items: TWO_REPOS })).observations.flatMap((o) =>
    o.evidence.map((e) => e.detail)
  );
  assert.ok(details.includes('atlas: 12 commits from 2026-11-02 to 2026-11-20'), String(details));
  assert.ok(details.includes('harbour: 8 commits from 2026-10-20 to 2026-11-12'), String(details));
  assert.ok(details.includes('14 commits at 1am, from 2026-10-20 to 2026-11-20'), String(details));
  assert.ok(!details.some((d) => d.includes('in 90 days')), String(details));

  const summary = summarize(findings({ items: TWO_REPOS }));
  assert.ok(
    summary.split('\n').some((l) => l.startsWith('Commit hours, from 2026-10-20 to 2026-11-20: ')),
    summary
  );
});

test('the local reveal says "1 commit" for one, and keeps the thousands comma for many', () => {
  const items = [
    repo('solo', 1, '2026-11-20', '2026-11-20'),
    repo('mill', 1234, '2026-09-01', '2026-11-20'),
    {
      ...HOURS,
      text: 'Your 1 commit from 2026-11-20 to 2026-11-20 peak at 09:00.',
      weight: 1,
      facts: { h09: 1 }
    }
  ];
  const details = localReveal(findings({ items })).observations.flatMap((o) =>
    o.evidence.map((e) => e.detail)
  );
  assert.ok(details.includes('solo: 1 commit from 2026-11-20 to 2026-11-20'), String(details));
  assert.ok(details.includes('mill: 1,234 commits from 2026-09-01 to 2026-11-20'), String(details));
  assert.ok(details.includes('1 commit at 9am, from 2026-09-01 to 2026-11-20'), String(details));
});

test('commit hours from each repo are summed into one line and one best hour', () => {
  const hoursIn = (repoName: string, facts: Record<string, number>): RawItem => ({
    ...HOURS,
    key: `git-hours:${repoName}`,
    label: `Commit hours in ${repoName}`,
    facts
  });
  const items = [
    repo('atlas', 12, '2026-11-02', '2026-11-20'),
    repo('harbour', 8, '2026-10-20', '2026-11-12'),
    hoursIn('atlas', { h01: 5, h14: 6 }),
    hoursIn('harbour', { h01: 9, h14: 0 })
  ];
  const summary = summarize(findings({ items })).split('\n');
  assert.deepEqual(
    summary.filter((l) => l.startsWith('Commit hours')),
    ['Commit hours, from 2026-10-20 to 2026-11-20: h01:14 h14:6']
  );
  const details = localReveal(findings({ items })).observations.flatMap((o) =>
    o.evidence.map((e) => e.detail)
  );
  assert.ok(details.includes('14 commits at 1am, from 2026-10-20 to 2026-11-20'), String(details));
});

test("commit hours made with an AI agent are a line of their own, never the user's best hour", () => {
  const agentHours: RawItem = {
    ...HOURS,
    key: 'git-agent-hours:~/code/atlas',
    label: 'Commit hours with an AI agent in atlas',
    weight: 40,
    facts: { h01: 30, h02: 10 }
  };
  const own: RawItem = { ...HOURS, key: 'git-hours:~/code/atlas', facts: { h01: 0, h14: 6 } };
  const atlas = repo('atlas', 46, '2026-10-20', '2026-11-20');
  atlas.facts = { ...atlas.facts, agentCommits90d: 40 };
  const items = [atlas, own, agentHours];
  const summary = summarize(findings({ items })).split('\n');
  assert.deepEqual(
    summary.filter((l) => l.startsWith('Commit hours')),
    [
      "Commit hours, the user's own, from 2026-10-20 to 2026-11-20: h01:0 h14:6",
      "Commit hours with an AI agent (the agent's hours, not the user's), from 2026-10-20 to 2026-11-20: h01:30 h02:10"
    ]
  );
  // The repo line keeps its folders beside the agent's count.
  const line = summary.find((l) => l.startsWith('- atlas ('));
  assert.match(line ?? '', /agentCommits90d=40/);
  assert.match(line ?? '', /topFolders=apps, docs/);
  const details = localReveal(findings({ items })).observations.flatMap((o) =>
    o.evidence.map((e) => e.detail)
  );
  assert.ok(details.includes('6 commits at 2pm, from 2026-10-20 to 2026-11-20'), String(details));
});

test('a repo without its first commit keeps saying 90 days', () => {
  // As a scan before the first commit was kept wrote it.
  const old: RawItem = {
    ...repo('atlas', 12, '2026-11-02', '2026-11-20'),
    facts: { commits90d: 12, lastCommit: '2026-11-20' }
  };
  const details = localReveal(findings({ items: [old, HOURS] })).observations.flatMap((o) =>
    o.evidence.map((e) => e.detail)
  );
  assert.ok(details.includes('atlas: 12 commits in 90 days'), String(details));
  assert.ok(details.includes('14 commits at 1am in 90 days'), String(details));
  const summary = summarize(findings({ items: [old, HOURS] }));
  assert.ok(
    summary.split('\n').some((l) => l.startsWith('Commit hours: ')),
    summary
  );
});

/** The details of the local reveal's "You are building" observation. */
const repoLines = (items: RawItem[]) =>
  localReveal(findings({ items }))
    .observations.find((o) => o.bucket === 'projects')
    ?.evidence.map((e) => e.detail) ?? [];

/** The git scanner's other items: weighed by files, libraries or one commit, never commits. */
const NOT_REPOS: RawItem[] = [
  {
    source: 'git',
    kind: 'language',
    key: 'TypeScript',
    label: 'TypeScript',
    text: '',
    weight: 400
  },
  {
    source: 'git',
    kind: 'repo-languages',
    key: '~/code/atlas',
    label: 'atlas',
    text: '',
    weight: 300
  },
  { source: 'git', kind: 'repo-deps', key: '~/code/atlas', label: 'atlas', text: '', weight: 60 },
  { source: 'git', kind: 'commit', key: 'c0ffee', label: 'Fix the map', text: '', weight: 30 }
];

test("the local reveal's repo lines come from repos only, however heavy the other git items", () => {
  assert.deepEqual(repoLines([...NOT_REPOS, ...TWO_REPOS]), [
    'atlas: 12 commits from 2026-11-02 to 2026-11-20',
    'harbour: 8 commits from 2026-10-20 to 2026-11-12'
  ]);
});

test('the local reveal names as many repos as there are, with nothing to fill the rest', () => {
  const light = NOT_REPOS.map((i) => ({ ...i, weight: 1 }));
  const one = repo('atlas', 12, '2026-11-02', '2026-11-20');
  assert.deepEqual(repoLines([one, ...light]), ['atlas: 12 commits from 2026-11-02 to 2026-11-20']);
  const claims = localReveal(findings({ items: [one, ...light] })).observations.map((o) => o.claim);
  assert.ok(claims.includes('You are building atlas.'), String(claims));
});

test('a failed reveal call is marked as the plainer reveal', async () => {
  useCliRunner(fakeCli(() => ({ code: 1 })).runner);
  try {
    const reveal = await runWith(agent, NOW);
    assert.equal(reveal.generatedBy, 'local');
    assert.equal(reveal.fellBack, true);
  } finally {
    useCliRunner(null);
  }
});

test('a reveal the AI wrote is not marked as the plainer one', async () => {
  useCliRunner(
    fakeCli(() => ({ value: { headline: 'Someone', observations: [], questions: [] } })).runner
  );
  try {
    const reveal = await runWith(agent, NOW);
    assert.equal(reveal.generatedBy, 'claude');
    assert.equal(reveal.fellBack, undefined);
  } finally {
    useCliRunner(null);
  }
});

test('the reveal summary includes password examples', async () => {
  const fake = fakeCli(() => ({ value: { headline: 'Someone', observations: [], questions: [] } }));
  useCliRunner(fake.runner);
  try {
    await agentReveal(agent, 'Documents:\n- wifi password: orchard42\n- pear notes', {
      withheld: [],
      now: NOW
    });
    assert.equal(fake.runs.length, 1);
    assert.match(fake.runs[0].input, /password/i);
    assert.match(fake.runs[0].input, /- pear notes/);
  } finally {
    useCliRunner(null);
  }
});

test('the local reveal counts agent sessions once, as each agent total, never again by project', () => {
  const agentItem = (kind: string, key: string, sessions: number): RawItem => ({
    source: 'agents',
    kind,
    key,
    label: key,
    text: '',
    weight: sessions,
    facts: { sessions30d: sessions }
  });
  const items = [
    agentItem('agent', 'claude', 3),
    agentItem('agent', 'codex', 2),
    agentItem('agent-project', 'claude:atlas', 3),
    agentItem('agent-project', 'codex:harbour', 2)
  ];
  const details = localReveal(findings({ items })).observations.flatMap((o) =>
    o.evidence.map((e) => e.detail)
  );
  assert.ok(details.includes('5 agent sessions in 30 days'), String(details));
});

test('a private Linux reveal can say something useful without launch history or an AI', () => {
  const row = (
    source: RawItem['source'],
    kind: string,
    key: string,
    facts: RawItem['facts']
  ): RawItem => ({
    source,
    kind,
    key,
    label: 'private-label',
    text: 'private-text',
    weight: 43,
    facts
  });
  const items = [
    row('files', 'file-type', 'md', { type: 'document', count: 5 }),
    row('files', 'file-type', 'pdf', { type: 'document', count: 7 }),
    row('files', 'file-type', 'ods', { type: 'spreadsheet', count: 1 }),
    row('files', 'file-type', 'pem', { type: 'key', count: 500 }),
    row('browser', 'domain', 'private-site.example', { minutes30d: 3 }),
    row('browser', 'domain', 'old.example', { minutes30d: 0 }),
    row('apps', 'app', 'private-app', { installed: true, uses: null }),
    row('apps', 'app', 'private-app', { installed: true, uses: null }),
    row('apps', 'app-recents', 'vscode', { list: 'recent-project', count: 2 }),
    row('apps', 'app-recents', 'private-editor', { list: 'recent-project', count: 21 }),
    row('apps', 'recent-project', 'private-path', {}),
    row('apps', 'app-recents', 'slack', { list: 'workspace', count: 4 }),
    row('screenshots', 'screenshots', 'screenshots', { total: 24, last30d: 3 })
  ];
  const result = localReveal(findings({ items }), wordsFor('computer'));
  assert.deepEqual(
    result.observations.map((o) => o.claim),
    [
      'I found 12 documents and 1 spreadsheet in the folders you chose.',
      'VS Code lists 2 recent projects.',
      'I can see visits to at least 1 site in the past 30 days.',
      'I found 3 screenshots from the past 30 days.',
      'I found 1 app installed on this computer.'
    ]
  );
  assert.deepEqual(result.headlineRestsOn, [['o1'], ['o2']]);
  const files = result.observations[0];
  assert.deepEqual(files.evidence, [{ source: 'files', detail: '12 documents and 1 spreadsheet' }]);
  assert.deepEqual(
    readHeroes(files.highlights).map((h) => [h.figure, h.label]),
    [
      ['12', 'documents'],
      ['1', 'spreadsheet']
    ]
  );
  assert.equal(result.script?.filter((b) => b.kind === 'observation').length, 5);
  assert.doesNotMatch(
    JSON.stringify(result),
    /private-|\.example|500|Mac|Spotlight|uses|every day/
  );
  assert.equal(localReveal(findings({ items }), wordsFor('Mac')).observations.length, 0);
});

test('on Linux no launch counts, guesses from old visits or claims of daily use', () => {
  const items: RawItem[] = [
    {
      source: 'apps',
      kind: 'app',
      key: 'app',
      label: 'Editor',
      text: '',
      weight: 2,
      facts: { uses: 2 }
    },
    {
      source: 'browser',
      kind: 'domain',
      key: 'site',
      label: 'old.example',
      text: '',
      weight: 10,
      facts: { minutes30d: 0 }
    }
  ];
  const linux = wordsFor('computer');
  const empty = localReveal(findings({ items }), linux);
  assert.equal(empty.observations.length, 0);
  assert.match(empty.script?.[0]?.text ?? '', /too little/);
  items.push({
    source: 'agents',
    kind: 'agent',
    key: 'agent',
    label: 'Agent',
    text: '',
    weight: 1,
    facts: { sessions30d: 1 }
  });
  const one = localReveal(findings({ items }), linux);
  assert.deepEqual(
    one.observations.map((o) => o.evidence[0].detail),
    ['1 agent session in 30 days']
  );
  assert.doesNotMatch(JSON.stringify(one), /every day|Spotlight/);
});

/** A scanned item as the scan logs it. */
function logged(item: RawItem): UuliEvent {
  const at = NOW.toISOString();
  const id = itemId(item);
  return {
    id: `${item.source}:${id}@${at}`,
    at,
    seen: at,
    source: item.source,
    kind: 'item',
    handles: [],
    body: { itemId: id, item: { ...item } }
  };
}

test("the AI's bucket for an app moves only that app, never a file of the same name", async () => {
  const mem = await memory();
  const app: RawItem = {
    source: 'apps',
    kind: 'app',
    key: '/System/Applications/Notes.app',
    label: 'Notes',
    text: 'Notes, used 40 times.',
    weight: 40
  };
  const file: RawItem = {
    source: 'files',
    kind: 'file',
    key: '~/Documents/notes',
    label: 'notes',
    text: 'A text file in Documents',
    weight: 1
  };
  await mem.appendEvents([logged(app), logged(file)]);
  const bucketOf = async (item: RawItem) => (await mem.node(itemId(item)))?.bucket;
  useCliRunner(
    fakeCli(() => ({
      value: {
        headline: 'Someone',
        observations: [],
        questions: [],
        categories: [{ label: 'Notes', bucket: 'machine' }]
      }
    })).runner
  );
  try {
    await runWith(agent, NOW);
    const before = await bucketOf(file);
    assert.notEqual(before, 'machine', 'nothing puts the file there but the label');
    assert.equal(await bucketOf(app), 'machine');
    // The next run applies the choice again, to the app it was made for and nothing else.
    await runWith(agent, NOW);
    assert.equal(await bucketOf(app), 'machine');
    assert.equal(await bucketOf(file), before);
  } finally {
    useCliRunner(null);
    await mem.resetGathered();
    await mem.setSetting('bucket-overrides', null);
  }
});

test('a timed out storyteller goes local without sending the larger summary', async () => {
  const fake = fakeCli(() => ({ timedOut: true }));
  useCliRunner(fake.runner);
  try {
    const shown = await runWith(agent, NOW);
    assert.equal(shown.generatedBy, 'local');
    const requests = fake.runs.filter((r) => r.args.includes('--json-schema'));
    assert.equal(requests.length, 1);
    assert.equal(requests[0].ms, 300_000);
    assert.ok(requests[0].args.includes('low'));
  } finally {
    useCliRunner(null);
  }
});

for (const succeeds of [true, false])
  test(
    'an empty portrait followed by a ' +
      (succeeds ? 'successful' : 'failed') +
      ' summary records the final severity',
    async (t) => {
      const { openHistory } = await import('#lib/server/diagnostic-store.ts');
      const { withHistory } = await import('#lib/server/diagnostics.ts');
      const history = openHistory(join(dir, 'portrait-' + succeeds));
      t.after(() => history.close());
      const ids = ['one', 'two'];
      const summary = {
        headline: 'Garden',
        chapters: ids.map((id) => ({ id, title: id, observationIds: [id] })),
        observations: ids.map((id) => ({
          id,
          claim: 'You plan the garden.',
          confidence: 'high',
          bucket: 'work',
          why: '',
          evidence: []
        })),
        questions: [],
        script: []
      };
      let count = 0;
      const fake = fakeCli((run) => {
        if (!run.args.includes('--json-schema')) return { value: {} };
        const schema = JSON.parse(run.args[run.args.indexOf('--json-schema') + 1]);
        if (schema.properties.chapters?.items.properties.truths) {
          count++;
          return { value: { chapters: [] } };
        }
        if (!schema.properties.observations) return { value: {} };
        count++;
        return succeeds ? { value: summary } : { code: 1 };
      });
      useCliRunner(fake.runner);
      t.after(() => useCliRunner(null));
      const reveal = await withHistory(history, () => runWith(agent, NOW));
      assert.equal(count, 2);
      if (succeeds) assert.equal(reveal.chapters?.length, 2);
      const rows = history.read(0).filter((row) => row.event === 'reveal.validation');
      assert.ok(
        rows.some((r) => r.level === (succeeds ? 'warn' : 'error')),
        JSON.stringify(rows)
      );
      assert.equal(
        rows.some((r) => r.level === 'error'),
        !succeeds
      );
    }
  );
test('Codex normalization keeps the required portrait chapter and truth minimums', async (t) => {
  const { codexSchema } = await import('#lib/server/ai/codex-schema.ts');
  const fake = fakeCli(() => ({ timedOut: true }));
  useCliRunner(fake.runner);
  t.after(() => useCliRunner(null));
  await runWith(agent, NOW);
  const args = fake.runs.find(
    ({ args }) =>
      args.includes('--json-schema') &&
      JSON.parse(args[args.indexOf('--json-schema') + 1]).properties.chapters?.items.properties
        .truths
  )!.args;
  const raw = JSON.parse(args[args.indexOf('--json-schema') + 1]);
  const chapters = codexSchema(raw).properties?.chapters;
  assert.equal(chapters?.minItems, 1);
  assert.equal(chapters?.items?.properties?.truths.minItems, 1);
});
