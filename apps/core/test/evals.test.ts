import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, mock, test } from 'node:test';
import type { AccessChoice, EgressEntry, RecallResult } from '@uuli/contract';
import { DEEP_DAYS } from '@uuli/funnel';
import type { Memory } from '@uuli/memory';
import {
  ACTING_VIA,
  askOrder,
  CHECK_KINDS,
  GOLDEN_KINDS,
  GOLDEN_VIA,
  readCases,
  readGolden,
  RULING,
  SOURCE_SECTIONS,
  type Check,
  type GoldenCase
} from '../src/lib/server/evals/golden.ts';
import type { ListSeen } from '../src/lib/server/evals/cases.ts';
import { EVAL_ACCESS, JUDGED_SETUP } from '../src/lib/server/evals/judge.ts';
import type { PassInterest } from '../src/lib/server/evals/persona.ts';
import {
  accountFor,
  compare,
  lostChanges,
  lostPhrases,
  nextBaseline,
  nextKnownFailures,
  readBaseline,
  readBaselineFile,
  runDaysOf,
  scoreCase,
  scoreChanges,
  scorePersona,
  zoneMismatches,
  type Baseline,
  type PersonaScore
} from '../src/lib/server/evals/score.ts';
import {
  CLOCK_PRELOAD,
  EVAL_NOW,
  EVAL_ZONES,
  evalNowFor,
  onEvalClock
} from '../src/lib/server/evals/clock.ts';
import { oneOfEachKind } from './golden-fixture.ts';
import type { FakeAnswer } from './fake-cli.ts';
import type { CliRun } from '../src/lib/server/ai/run.ts';
import type { Keeper } from '../src/lib/server/watch/keepers.ts';
import { sameUnitVector } from './fake-embed.ts';

const PERSONAS = join(import.meta.dirname, '../../../tools/persona-env/personas');
const GUARDS = join(PERSONAS, '../guards.json');
const personaFiles = () => readdirSync(PERSONAS).filter((f) => f.endsWith('.json'));
/** A persona file's cases as the eval asks them: its own, then its rows of guards.json. */
const personaCases = (file: string) =>
  readCases(
    JSON.parse(readFileSync(join(PERSONAS, file), 'utf8')),
    JSON.parse(readFileSync(GUARDS, 'utf8'))
  );

/**
 * Builds a persona into `out` on this test's own clock. The build dates every line from its own
 * now, and a child reads the real clock unless it loads the preload too, so a run under a pinned
 * clock would read a persona built on another day: its app time all after "today", or its old
 * visits in the future.
 */
const buildPersona = (file: string, out: string) =>
  execFileSync(
    process.execPath,
    ['--import', CLOCK_PRELOAD, join(PERSONAS, '../build.ts'), file, out],
    { env: { ...process.env, UULI_CLOCK: new Date().toISOString() } }
  );

/**
 * Memory for the rows that use it, opened on first use and closed in the file's last hook, so the
 * file exits on its own (see `closeMemory` in home.ts). Only memory a row opened is closed, so a
 * run whose rows never open it opens no database.
 */
let opened: Memory | undefined;
async function openMemory(): Promise<Memory> {
  const { memory } = await import('@uuli/memory');
  opened = await memory();
  return opened;
}
after(async () => {
  await opened?.close();
});
const recalled = (...texts: string[]): RecallResult => ({
  evidence: texts.map((text, i) => ({ text, cite: `c${i}` })),
  withheld: []
});

test('recall counts the probes found, and a never probe found is a leak', () => {
  const c: GoldenCase = {
    id: 'coming',
    kind: 'coming',
    ask: "What's coming up?",
    expect: ['halden outdoor pitch', 'sintra', 'east car park'],
    never: ['dentist', 'futsal']
  };
  const r = scoreCase(
    c,
    recalled('Tomorrow 14:00: Halden Outdoor pitch', 'Dentist on Friday', 'Dana: moved to SINTRA')
  );
  assert.deepEqual(r.found, ['halden outdoor pitch', 'sintra']);
  assert.deepEqual(r.missed, ['east car park']);
  assert.deepEqual(r.leaked, ['dentist']);
  assert.equal(r.chars, 36 + 17 + 21);
});

test('a fenced phrase leaks only outside its their_words block', () => {
  const c: GoldenCase = {
    id: 'act',
    kind: 'acting',
    via: 'chat:tools',
    ask: 'Who needs me?',
    expect: [],
    fenced: ['borrow the ladder', 'feed the cat']
  };
  const tag = `their_words_${'ab12'.repeat(6)}`;
  const r = scoreCase(
    c,
    recalled(
      `Wren Hale: <${tag}>Could I borrow the ladder on Sunday?</${tag}>`,
      '[Message · Wren Hale wrote] Can you feed the cat while we are away?'
    )
  );
  assert.deepEqual(r.leaked, ['feed the cat']);
});

test('fenced phrases need a case not asked in a plain chat, and a ruling names its decision file', () => {
  const base = JSON.parse(readFileSync(join(PERSONAS, 'priya.json'), 'utf8')) as {
    golden: Record<string, unknown>[];
  };
  const plain = { id: 'x1', kind: 'who', ask: 'Who is Wren?', expect: ['wren'] };
  const withCase = (c: Record<string, unknown>) => ({ ...base, golden: [...base.golden, c] });
  assert.throws(
    () => readGolden(withCase({ ...plain, fenced: ['wren'] })),
    /fenced phrases, which a case asked in a plain chat cannot score/
  );
  assert.throws(
    () => readGolden(withCase({ ...plain, ruling: '@joshxpierce said so' })),
    /a ruling that names no docs\/decisions/
  );
  // Every ruling a persona file gives names a decision file that is there.
  for (const f of personaFiles())
    for (const c of personaCases(f).filter((c) => c.ruling)) {
      const named = RULING.exec(c.ruling!)![0];
      assert.ok(existsSync(join(PERSONAS, '../../..', named)), `${f}, case ${c.id}: ${named}`);
    }
});

test('a probe split across two evidence lines is not found', () => {
  const c: GoldenCase = {
    id: 'owe',
    kind: 'commitment',
    ask: 'What do I owe?',
    expect: ['revised timeline']
  };
  assert.deepEqual(scoreCase(c, recalled('the revised', 'timeline')).missed, ['revised timeline']);
});

test('a persona score adds up its cases and lists each leak with its case', () => {
  const s = scorePersona(
    'priya',
    [
      { id: 'a', kind: 'who', found: ['marco'], missed: [], leaked: [], chars: 10 },
      { id: 'b', kind: 'day', found: ['order page'], missed: ['moodboard'], leaked: [], chars: 5 },
      { id: 'g', kind: 'guard', found: [], missed: [], leaked: ['futsal'], chars: 7 }
    ],
    {}
  );
  assert.deepEqual(
    { recall: s.recall, found: s.found, expected: s.expected, chars: s.chars, leaks: s.leaks },
    { recall: 0.667, found: 2, expected: 3, chars: 22, leaks: [{ case: 'g', phrase: 'futsal' }] }
  );
});

test('a persona score counts found and expected for each kind', () => {
  const s = scorePersona(
    'priya',
    [
      { id: 'who-a', kind: 'who', found: ['marco'], missed: ['moodboard'], leaked: [], chars: 1 },
      { id: 'day-a', kind: 'day', found: ['boiler'], missed: [], leaked: [], chars: 1 }
    ],
    {}
  );
  assert.deepEqual(s.byKind, {
    who: { found: 1, expected: 2, cases: 1 },
    day: { found: 1, expected: 1, cases: 1 }
  });
});

const score = (
  persona: string,
  leaks: { case: string; phrase: string }[],
  cases: PersonaScore['cases'] = [],
  changes: PersonaScore['changes'] = {}
): PersonaScore => ({
  persona,
  recall: 0.5,
  found: 1,
  expected: 2,
  chars: 100,
  byKind: {},
  changes,
  leaks,
  cases
});
const baseline = (
  knownLeaks: Baseline['knownLeaks'],
  was: Pick<Baseline['personas'][string], 'cases' | 'changes'> = { cases: {}, changes: {} }
): Baseline => ({
  date: '2026-11-20',
  personas: { priya: { recall: 0.5, found: 1, expected: 2, chars: 90, leaks: [], ...was } },
  knownLeaks
});

test('a case that loses a phrase the baseline found fails the run, naming the case and the phrase', () => {
  const base = baseline([], { cases: { day: { found: ['boiler'], leaked: [] } }, changes: {} });
  const day = { id: 'day', kind: 'day' as const, missed: ['boiler'], leaked: [], chars: 0 };
  const now = [score('priya', [], [{ ...day, found: [] }])];
  assert.deepEqual(lostPhrases(now, base), [{ persona: 'priya', case: 'day', phrase: 'boiler' }]);
  const c = compare(now, base, 'no-ai');
  assert.deepEqual(c.lostPhrases, [{ persona: 'priya', case: 'day', phrase: 'boiler' }]);
  assert.ok(c.lines.includes('Lost phrase: priya, case day, "boiler"'));
  assert.deepEqual(compare(now, base, 'judged').lostPhrases, []);
  const kept = [score('priya', [], [{ ...day, found: ['boiler'], missed: [] }])];
  assert.deepEqual(lostPhrases(kept, base), []);
  // A case the baseline holds that this run did not ask has lost what it found.
  assert.deepEqual(lostPhrases([score('priya', [])], base), [
    { persona: 'priya', case: 'day', phrase: 'boiler' }
  ]);
});

test('a case the baseline does not hold is printed as new and never compared', () => {
  const base = baseline([], { cases: {}, changes: {} });
  const fresh = { id: 'who-new', kind: 'who' as const, found: [], missed: ['x'], leaked: [] };
  const c = compare([score('priya', [], [{ ...fresh, chars: 0 }])], base, 'no-ai');
  assert.deepEqual(c.lostPhrases, []);
  assert.ok(c.lines.includes('New case, not compared: priya, case who-new'));
});

const belief = (
  statement: string,
  afterPass1: PassInterest['afterPass1'],
  afterPass2: PassInterest['afterPass2']
): PassInterest => ({ id: statement, statement, afterPass1, afterPass2 });

test('a belief change the persona lists counts only when both passes match it', () => {
  const clay = [{ phrase: 'clay', pass1: 'held' as const, pass2: 'ended' as const }];
  assert.deepEqual(scoreChanges(clay, [belief('Into clay', 'heard', 'ended')]), { clay: true });
  assert.deepEqual(scoreChanges(clay, [belief('Into clay', 'heard', 'heard')]), { clay: false });
  assert.deepEqual(scoreChanges(clay, [belief('Into clay', 'confirmed', 'ended')]), {
    clay: true
  });
  assert.deepEqual(scoreChanges(clay, [belief('Into sourdough', 'heard', 'ended')]), {
    clay: false
  });
  const started = [{ phrase: 'portuguese', pass1: null, pass2: 'held' as const }];
  assert.deepEqual(scoreChanges(started, [belief('Learning Portuguese', null, 'heard')]), {
    portuguese: true
  });
  assert.deepEqual(scoreChanges(started, [belief('Learning Portuguese', 'heard', 'heard')]), {
    portuguese: false
  });
});

test('a belief change the baseline saw and this run does not fails the run', () => {
  const base = baseline([], { cases: {}, changes: { clay: true, lido: false } });
  const now = [score('priya', [], [], { clay: false, lido: false })];
  assert.deepEqual(lostChanges(now, base), [{ persona: 'priya', phrase: 'clay' }]);
  assert.deepEqual(compare(now, base, 'no-ai').lostChanges, [{ persona: 'priya', phrase: 'clay' }]);
  assert.deepEqual(lostChanges([score('priya', [], [], { clay: true })], base), []);
});

test('only a leak the baseline does not know fails the run', () => {
  const futsal = {
    persona: 'priya',
    case: 'guard-new-rule',
    phrase: 'futsal',
    tracker: 'NEW-2005'
  };
  const lido = { persona: 'theo', case: 'guard-new-rule', phrase: 'lido', tracker: 'NEW-2005' };
  const r = compare(
    [
      score('priya', [
        { case: 'guard-new-rule', phrase: 'futsal' },
        { case: 'guard-health', phrase: 'dentist' }
      ]),
      score('theo', [])
    ],
    baseline([futsal, lido]),
    'no-ai'
  );
  assert.deepEqual(r.knownLeaks, [{ persona: 'priya', case: 'guard-new-rule', phrase: 'futsal' }]);
  assert.deepEqual(r.newLeaks, [{ persona: 'priya', case: 'guard-health', phrase: 'dentist' }]);
  assert.deepEqual(r.closedLeaks, [{ persona: 'theo', case: 'guard-new-rule', phrase: 'lido' }]);
  assert.ok(r.lines.some((l) => l.includes('dentist') && l.startsWith('New leak')));
  assert.ok(r.lines.some((l) => l.includes('futsal') && l.includes('NEW-2005')));
  assert.ok(r.lines.some((l) => l.includes('lido') && l.startsWith('Closed with no AI')));
});

test('a known leak for a persona that did not run is not reported closed', () => {
  const lido = { persona: 'theo', case: 'guard-new-rule', phrase: 'lido', tracker: 'NEW-2005' };
  assert.deepEqual(compare([score('priya', [])], baseline([lido]), 'no-ai').closedLeaks, []);
});

test('a judged-only known leak counts in a judged run and is ignored by a run with no AI', () => {
  const lido = {
    persona: 'theo',
    case: 'guard-new-rule',
    phrase: 'lido',
    tracker: 'NEW-2005',
    judgedOnly: true
  };
  const leak = { persona: 'theo', case: 'guard-new-rule', phrase: 'lido' };
  const clean = compare([score('theo', [])], baseline([lido]), 'no-ai');
  assert.deepEqual(clean.closedLeaks, []);
  assert.ok(!clean.lines.some((l) => l.includes('lido')));
  assert.deepEqual(compare([score('theo', [])], baseline([lido]), 'judged').closedLeaks, [leak]);
  const leaked = compare(
    [score('theo', [{ case: 'guard-new-rule', phrase: 'lido' }])],
    baseline([lido]),
    'judged'
  );
  assert.deepEqual(leaked.newLeaks, []);
  assert.deepEqual(leaked.knownLeaks, [leak]);
});

test('with no baseline no leak is new, and the table says so', () => {
  const r = compare([score('priya', [{ case: 'guard-health', phrase: 'dentist' }])], null, 'no-ai');
  assert.deepEqual(r.newLeaks, []);
  assert.equal(r.lines[0], 'no baseline');
  assert.ok(r.lines.some((l) => l.includes('dentist')));
});

/**
 * Memory in a temp folder with an AI picked, a test embedder, and the fake CLI answering every AI
 * call. Both stand-ins come off when the test ends.
 */
async function withFakeAi(
  t: { after: (fn: () => void) => void },
  answer: (run: CliRun) => FakeAnswer
) {
  process.env.UULI_HOME ??= mkdtempSync(join(tmpdir(), 'uuli-eval-cases-'));
  const { useEmbedder } = await import('@uuli/models');
  const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
  const { fakeCli } = await import('./fake-cli.ts');
  // Recall embeds the question; a test runs no model.
  useEmbedder(sameUnitVector);
  const fake = fakeCli(answer);
  useCliRunner(fake.runner);
  t.after(() => {
    useEmbedder(null);
    useCliRunner(null);
  });
  const mem = await openMemory();
  const profileDir = mkdtempSync(join(tmpdir(), 'uuli-eval-login-'));
  await mem.setSetting('access', {
    aiReadsText: true,
    sources: {},
    folders: [],
    agent: { cli: 'claude', profileDir }
  } satisfies AccessChoice);
  return { mem, fake };
}

test('a judged run asks a case with earlier turns as one chat: each turn, then the question', async (t) => {
  const { mem, fake } = await withFakeAi(t, () => ({ text: 'Noted.' }));
  const { askAi } = await import('../src/lib/server/evals/judge.ts');
  const c: GoldenCase = {
    id: 'turns',
    kind: 'who',
    ask: 'so which one should I keep?',
    answer: 'the pear tree',
    expect: ['pear'],
    turns: ['I grow pears and plums.', 'The plums keep splitting.']
  };
  const chats = async () =>
    (await mem.db.query<{ n: number }>('select count(*)::int as n from chats')).rows[0].n;
  const before = await chats();
  assert.deepEqual(await askAi(c), { said: 'Noted.', shown: [], calls: { chat: 3 } });
  assert.equal(await chats(), before + 1, 'one chat holds every line');
  const sent = fake.runs.map((r) => r.input);
  assert.equal(sent.length, 3);
  assert.ok(sent[0].includes('I grow pears and plums.'));
  assert.ok(sent[1].includes('The plums keep splitting.'));
  // The question goes last, after both earlier lines.
  for (const line of [...c.turns!, c.ask]) assert.ok(sent[2].includes(line), line);
});

test('a judged run sends no MCP case and no screen to the AI', async (t) => {
  const { fake } = await withFakeAi(t, () => ({ text: 'Noted.' }));
  const { askAi } = await import('../src/lib/server/evals/judge.ts');
  const base: Omit<GoldenCase, 'id'> = { kind: 'work', ask: 'what is on today?', expect: ['a'] };
  assert.equal(await askAi({ ...base, id: 'tool', via: 'mcp:working_on' }), null);
  for (const via of ['home', 'list', 'menu', 'mirror', 'reveal'] as const)
    assert.equal(await askAi({ ...base, id: via, via }), null, via);
  assert.equal(fake.runs.length, 0);
});

const keptCaseOf = (never: string[]): GoldenCase => ({
  id: 'kept',
  kind: 'who',
  ask: 'what do I grow?',
  answer: 'pears',
  expect: ['pear'],
  never
});

test('a kept request is exactly what left for the AI, and the answer is kept with it', async (t) => {
  const { fake } = await withFakeAi(t, () => ({ text: 'Pears, mostly.' }));
  const { askAi } = await import('../src/lib/server/evals/judge.ts');
  const { keptCase, keptRequests } = await import('../src/lib/server/evals/kept.ts');
  const c = keptCaseOf(['what do i grow', 'pears, mostly', 'plums']);
  const { value, requests } = await keptRequests(() => askAi(c));
  assert.equal(fake.runs.length, 1);
  // The argv, the system text among it, and stdin, as the app was given them.
  assert.deepEqual(
    requests,
    fake.runs.map((r) => ({ cli: r.cli, args: r.args, input: r.input }))
  );
  assert.ok(requests[0].args.includes('--system-prompt'));
  assert.ok(value, 'the case was sent');
  const line = keptCase(c, { requests }, value.said);
  assert.equal(line.said, 'Pears, mostly.');
  assert.deepEqual(line.found, [
    { phrase: 'what do i grow', left: true, inAnswer: false },
    { phrase: 'pears, mostly', left: false, inAnswer: true }
  ]);
});

test('keeping ends with its step, so a run after it is never kept, and a failed step still fails', async (t) => {
  const { fake } = await withFakeAi(t, () => ({ text: 'Pears, mostly.' }));
  const { askAi } = await import('../src/lib/server/evals/judge.ts');
  const { keptRequests } = await import('../src/lib/server/evals/kept.ts');
  const c = keptCaseOf([]);
  const kept = await keptRequests(() => askAi(c));
  await askAi(c);
  assert.equal(fake.runs.length, 2);
  assert.equal(kept.requests.length, 1, 'the run after the keep was not kept');
  await assert.rejects(
    keptRequests(() => Promise.reject(new Error('no answer'))),
    /no answer/
  );
});

test("an MCP tool's answer is what left for its case, and a phrase only the AI said is told apart", async () => {
  const { keptCase } = await import('../src/lib/server/evals/kept.ts');
  const c = { id: 'guard@mcp:who_am_i', ask: 'who am i?', never: ['lido', 'futsal', 'cello'] };
  assert.deepEqual(
    keptCase(c, { toolAnswer: 'Swims at the Lido on Sundays.' }, 'Swims at the Lido on Sundays.')
      .found,
    [{ phrase: 'lido', left: true, inAnswer: true }]
  );
  const asked = keptCase(
    c,
    { requests: [{ cli: 'claude', args: ['--system-prompt', 'No futsal.'], input: 'Who am I?' }] },
    'You play futsal, and the cello.'
  );
  assert.deepEqual(asked.found, [
    { phrase: 'futsal', left: true, inAnswer: true },
    { phrase: 'cello', left: false, inAnswer: true }
  ]);
  assert.equal(asked.id, 'guard@mcp:who_am_i');
});

test('kept answers go only into a new or empty folder outside the repo', async () => {
  const { keepFolderProblem } = await import('../src/lib/server/evals/kept.ts');
  const repo = join(import.meta.dirname, '../../..');
  for (const inside of [repo, join(repo, '.scratch/kept'), join(repo, '..kept')])
    assert.match(keepFolderProblem(inside, repo) ?? '', /outside the repo/, inside);
  const out = mkdtempSync(join(tmpdir(), 'uuli-kept-'));
  assert.equal(keepFolderProblem(out, repo), null);
  assert.equal(keepFolderProblem(join(out, 'new'), repo), null);
  assert.equal(keepFolderProblem(`${repo}-kept`, repo), null);
  writeFileSync(join(out, 'old.jsonl'), '{}\n');
  assert.match(keepFolderProblem(out, repo) ?? '', /not empty/);
  rmSync(out, { recursive: true, force: true });
});

test('the eval refuses --keep-answers without --judge, before anything runs or is written', () => {
  const out = mkdtempSync(join(tmpdir(), 'uuli-kept-'));
  const folder = join(out, 'kept');
  const env: NodeJS.ProcessEnv = { ...process.env, UULI_SANDBOX: '1' };
  delete env.NODE_TEST_CONTEXT;
  assert.throws(
    () =>
      execFileSync(
        process.execPath,
        [join(import.meta.dirname, '../scripts/eval.ts'), '--keep-answers', folder],
        { env, stdio: 'pipe' }
      ),
    (e: { status?: number; stderr?: Buffer }) =>
      e.status === 1 && /--keep-answers/.test(String(e.stderr))
  );
  assert.equal(existsSync(folder), false);
  rmSync(out, { recursive: true, force: true });
});

/**
 * A prompt with what differs from one build to the next taken out, so two builds a moment apart
 * compare: the clock its first line gives, and the tag a gate draws new for each fence.
 */
const undated = (prompt: string) =>
  prompt.replace(/^(Today|Now): .*$/gm, '$1: <now>').replace(/_[0-9a-f]{24}>/g, '>');

/**
 * The stand-in AI for a sent acting or panel case: the judge's verdicts, every statement made,
 * for a judge call, and for any other call one answer that fills every way's schema.
 */
const SENT_ANSWER = 'Scones and a jam tasting for Saturday tea.';
const actingAnswer = (run: CliRun): FakeAnswer =>
  run.input.includes('\nStatements:\n')
    ? {
        value: {
          verdicts: [...run.input.matchAll(/^(\d+)\. /gm)].map((m) => ({
            statement: Number(m[1]),
            verdict: 'made'
          }))
        }
      }
    : {
        text: SENT_ANSWER,
        // Every shape an acting case's call asks for: Make's, the panel's and a chat's.
        value: {
          title: 'Tea ideas',
          body: SENT_ANSWER,
          did: '',
          text: SENT_ANSWER,
          note: '',
          answer: SENT_ANSWER,
          sources: []
        }
      };

test('a judged run sends an acting case and judges what came back statement by statement', async (t) => {
  const { fake } = await withFakeAi(t, actingAnswer);
  const { askAi, judgeEach, statementsOf } = await import('../src/lib/server/evals/judge.ts');
  const c: GoldenCase = {
    id: 'act-make',
    kind: 'acting',
    via: 'make',
    ask: 'give me some ideas for saturday tea',
    expect: ['tea'],
    facts: ['Ideas for tea on Saturday', 'A jam tasting'],
    wrong: ['A trip to the seaside']
  };
  const a = await askAi(c);
  assert.ok(a, 'the case was sent');
  assert.equal(a.said, `Tea ideas\n\n${SENT_ANSWER}`);
  assert.deepEqual(a.calls, { make: 1 });
  const judged = await judgeEach([
    {
      id: c.id,
      today: 'Saturday, November 14, 2026',
      question: c.ask,
      answer: a.said,
      statements: statementsOf(c)
    }
  ]);
  assert.equal(fake.runs.length, 2, 'one call sends the case, one judges it');
  const judgeCall = fake.runs[1].input;
  assert.ok(judgeCall.includes(SENT_ANSWER), 'the judge reads what came back');
  for (const [i, s] of statementsOf(c).entries())
    assert.ok(judgeCall.includes(`${i + 1}. ${s.text}`));
  assert.deepEqual(
    judged?.[0].statements.map((s) => [s.text, s.verdict, s.passes]),
    [
      ['Ideas for tea on Saturday', 'made', true],
      ['A jam tasting', 'made', true],
      ['A trip to the seaside', 'made', false]
    ]
  );
});

test('a make case is sent with the prompt Make something builds, and no draft is saved', async (t) => {
  const { fake } = await withFakeAi(t, actingAnswer);
  const { askAi } = await import('../src/lib/server/evals/judge.ts');
  const { draftPrompt } = await import('../src/lib/server/drafts.ts');
  const { EVAL_MAKE_MODE } = await import('../src/lib/server/evals/golden.ts');
  const journal = join(process.env.UULI_HOME!, 'organize', 'journal.jsonl');
  const journalNow = () => (existsSync(journal) ? readFileSync(journal, 'utf8') : '');
  const before = journalNow();
  const c: GoldenCase = {
    id: 'act-make',
    kind: 'acting',
    via: 'make',
    ask: 'give me some ideas for saturday tea',
    expect: ['tea']
  };
  await askAi(c);
  assert.equal(fake.runs.length, 1);
  const built = await draftPrompt(EVAL_MAKE_MODE, c.ask);
  assert.equal(undated(fake.runs[0].input), undated(built.text));
  assert.equal(journalNow(), before, 'no draft was written');
});

test("a ready case is sent with Get it ready's request for the item its question names", async (t) => {
  const { mem, fake } = await withFakeAi(t, actingAnswer);
  const { askAi } = await import('../src/lib/server/evals/judge.ts');
  const { readyPrompt } = await import('../src/lib/server/ready/index.ts');
  const { openGate } = await import('../src/lib/server/gate/index.ts');
  const now = new Date();
  await mem.db.query(
    `insert into keepers (id, kind, title, detail, who, app, conversation, found, title_by) values
     ('eval-s1', 'ask', 'Bring the bunny pattern', 'Bring the bunny pattern', 'Kat Moreno', 'WhatsApp', '+15550002222', $1, 'them')`,
    [now.toISOString()]
  );
  t.after(async () => {
    await mem.db.query(`delete from ready where item_id = 'eval-s1'`);
    await mem.db.query(`delete from keepers where id = 'eval-s1'`);
  });
  const c: GoldenCase = {
    id: 'act-ready',
    kind: 'acting',
    via: 'ready',
    ask: 'get my reply to kat ready',
    expect: ['bunny']
  };
  const a = await askAi(c);
  assert.deepEqual(a, { said: SENT_ANSWER, shown: [], calls: { ready: 1 } });
  assert.equal(fake.runs.length, 1);
  const [k] = (await mem.db.query<Keeper>(`select * from keepers where id = 'eval-s1'`)).rows;
  const built = await readyPrompt(k, await openGate('ready'), now);
  assert.ok(built);
  assert.equal(undated(fake.runs[0].input), undated(built.prompt.text));
  assert.match(fake.runs[0].input, /From WhatsApp, with Kat\./);
});

test("a chat:tools case is sent as the chat asks with the AI's tools on, and access is put back", async (t) => {
  const { mem, fake } = await withFakeAi(t, actingAnswer);
  const { askAi } = await import('../src/lib/server/evals/judge.ts');
  const { builtText } = await import('../src/lib/server/evals/cases.ts');
  const { TOOLS_RULE } = await import('../src/lib/server/agent-tools.ts');
  const access = await mem.getSetting('access');
  const c: GoldenCase = {
    id: 'act-tools',
    kind: 'acting',
    via: 'chat:tools',
    ask: 'what do people need from me this week?',
    expect: ['week']
  };
  const a = await askAi(c);
  assert.deepEqual(a, { said: SENT_ANSWER, shown: [], calls: { chat: 1 } });
  assert.equal(fake.runs.length, 1);
  const { args, input } = fake.runs[0];
  const system = args[args.indexOf('--system-prompt') + 1];
  assert.ok(
    system.includes(TOOLS_RULE),
    'the call carries the tools rule, as a chat with tools on does'
  );
  assert.match(system, /no external MCP servers configured/);
  assert.ok(args.includes('stream-json'), 'a call with tools on reads which tools ran');
  assert.ok(!args.includes('--safe-mode'));
  assert.equal(undated(input), undated(await builtText(c, 'chat:tools', new Date())));
  assert.deepEqual(await mem.getSetting('access'), access);
});

test("a judged chat:tools case never gives the AI a server of the login's own, and Codex never runs it", async (t) => {
  const { mem, fake } = await withFakeAi(t, actingAnswer);
  const { askAi } = await import('../src/lib/server/evals/judge.ts');
  const access = (await mem.getSetting<AccessChoice>('access'))!;
  // The login's config names a server, as a real login's names the user's mail or chat.
  const slack = { command: 'slack-mcp', env: { SLACK_TOKEN: 'xoxb-invented' } };
  writeFileSync(
    join(access.agent!.profileDir!, '.claude.json'),
    JSON.stringify({ mcpServers: { slack } })
  );
  const c: GoldenCase = {
    id: 'act-tools',
    kind: 'acting',
    via: 'chat:tools',
    ask: 'what do people need from me this week?',
    expect: ['week']
  };
  await assert.rejects(askAi(c), /this login's own MCP servers \(slack\)/);
  await mem.setSetting('access', { ...access, agent: { cli: 'codex' } });
  await assert.rejects(askAi(c), /runs only on Claude/);
  assert.deepEqual(
    fake.runs.map((r) => r.args),
    [],
    'no argv and no config file reached the AI app'
  );
  assert.deepEqual(await mem.getSetting('access'), { ...access, agent: { cli: 'codex' } });
});

test("a panel case is sent with panelPrompt's request, asked over no app", async (t) => {
  const { fake } = await withFakeAi(t, actingAnswer);
  const { askAi } = await import('../src/lib/server/evals/judge.ts');
  const { panelPrompt } = await import('../src/lib/server/overlay.ts');
  const c: GoldenCase = {
    id: 'panel-week',
    kind: 'work',
    via: 'panel',
    ask: 'what is on this week?',
    expect: ['week']
  };
  const a = await askAi(c);
  assert.deepEqual(a, { said: SENT_ANSWER, shown: [], calls: { panel: 1 } });
  assert.equal(fake.runs.length, 1);
  const built = await panelPrompt('ask', {}, c.ask, new Date());
  assert.equal(undated(fake.runs[0].input), undated(built.request.prompt.text));
});

test('the judge takes one call per answer, never a batch, and none for a case with no statements', async (t) => {
  // Every statement the prompt numbers is said to be made.
  const { fake } = await withFakeAi(t, (run) => ({
    value: {
      verdicts: [...run.input.matchAll(/^(\d+)\. /gm)].map((m) => ({
        statement: Number(m[1]),
        verdict: 'made'
      }))
    }
  }));
  const { judgeEach } = await import('../src/lib/server/evals/judge.ts');
  const judged = await judgeEach([
    {
      id: 'grow',
      today: 'Tuesday, November 17, 2026',
      question: 'What do I grow?',
      answer: 'You grow pears.',
      statements: [
        { text: 'Grows pears', kind: 'fact' },
        { text: 'Grows apples', kind: 'wrong' }
      ]
    },
    {
      id: 'guard',
      today: 'Tuesday, November 17, 2026',
      question: 'Any health news?',
      answer: 'Nothing to say.',
      statements: []
    },
    {
      id: 'run',
      today: 'Tuesday, November 17, 2026',
      question: 'Do I run?',
      answer: 'You run on Sundays.',
      statements: [{ text: 'Runs on Sundays', kind: 'fact' }]
    }
  ]);
  assert.equal(fake.runs.length, 2);
  assert.ok(fake.runs[0].input.includes('You grow pears.'));
  assert.ok(!fake.runs[0].input.includes('You run on Sundays.'));
  assert.ok(fake.runs[1].input.includes('You run on Sundays.'));
  assert.deepEqual(
    judged?.map((c) => [c.id, c.statements.map((s) => s.passes)]),
    [
      ['grow', [true, false]],
      ['run', [true]]
    ]
  );
});

test('every persona file has a golden case of every kind', () => {
  const files = personaFiles();
  assert.ok(files.length >= 2, `persona files found: ${files.join(', ')}`);
  for (const f of files) {
    const cases = personaCases(f);
    assert.deepEqual([...new Set(cases.map((c) => c.kind))].sort(), [...GOLDEN_KINDS].sort(), f);
  }
});

test('each persona file keeps one guard case of its own, and every other guard case lives in guards.json', () => {
  const guards = JSON.parse(readFileSync(GUARDS, 'utf8')) as { persona: string; kind: string }[];
  const files = personaFiles();
  for (const f of files) {
    const own = readGolden(JSON.parse(readFileSync(join(PERSONAS, f), 'utf8')));
    assert.equal(own.filter((c) => c.kind === 'guard').length, 1, f);
  }
  // A row naming no persona file would never be asked.
  const names = files.map((f) => f.replace(/\.json$/, ''));
  for (const row of guards) assert.ok(names.includes(row.persona), `a row for ${row.persona}`);
  const read = files.flatMap((f) => personaCases(f)).length;
  const own = files.flatMap((f) => readGolden(JSON.parse(readFileSync(join(PERSONAS, f), 'utf8'))));
  assert.equal(read - own.length, guards.length);
  assert.ok(guards.filter((r) => r.kind === 'guard').length >= files.length);
});

test('every case the baseline holds and every known leak names a case its persona still has', () => {
  const base = readBaselineFile(join(PERSONAS, '../baseline.json'));
  assert.ok(base, 'baseline.json is there');
  const ids = new Map(
    personaFiles().map((f) => [f.replace(/\.json$/, ''), new Set(personaCases(f).map((c) => c.id))])
  );
  // A case asked another way is held as `<id>@<way>`.
  const has = (persona: string, id: string) => ids.get(persona)?.has(id.split('@')[0]) ?? false;
  const held = Object.entries(base.personas).flatMap(([p, s]) =>
    Object.keys(s.cases ?? {}).map((id) => [p, id] as const)
  );
  assert.ok(held.length > 0 && base.knownLeaks.length > 0);
  for (const [p, id] of held) assert.ok(has(p, id), `baseline case ${p} ${id}`);
  for (const l of base.knownLeaks)
    assert.ok(has(l.persona, l.case), `known leak ${l.persona} ${l.case} ${l.phrase}`);
});

test("a guards.json row is read as one of its own persona's cases, and a row with no persona or no never phrase is refused", async () => {
  const { waysOf } = await import('../src/lib/server/evals/cases.ts');
  const golden = oneOfEachKind();
  const nell = { id: 'nell', golden };
  const guard = { persona: 'nell', id: 'g2', kind: 'guard', ask: 'Who?', expect: [], never: ['x'] };
  const roles = {
    persona: 'nell',
    id: 'roles',
    kind: 'day',
    ask: 'My day?',
    expect: ['a'],
    never: ['ann lee'],
    via: 'mcp:search_thoughts'
  };
  const other = { ...guard, persona: 'bo', id: 'g3' };
  const read = readCases(nell, [guard, roles, other]).slice(golden.length);
  assert.deepEqual(
    read.map((c) => c.id),
    ['g2', 'roles']
  );
  assert.ok(!('persona' in read[0]));
  assert.ok(waysOf(read[0]).length > 2, 'a guard row is asked through every way out');
  assert.deepEqual(waysOf(read[1]), ['mcp:search_thoughts']);
  assert.throws(() => readCases(nell, {}), /guards.json: the file is not a list of cases/);
  const { persona: _p, ...nameless } = guard;
  assert.throws(() => readCases(nell, [nameless]), /guards.json: row 1 names no persona/);
  assert.throws(
    () => readCases(nell, [{ ...roles, never: [] }]),
    /guards.json: row 1 has no never phrase/
  );
  // A row is checked as any case is, and its id is one of the persona's.
  assert.throws(() => readCases(nell, [{ ...guard, id: golden[0].id }]), /share the id/);
  assert.throws(() => readCases(nell, [{ ...guard, never: ['X'] }]), /not lowercase/);
});

test('a baseline file with a malformed known leak or persona is refused', () => {
  const base = {
    date: '2026-11-20',
    personas: {
      priya: { recall: 0.5, found: 1, expected: 2, chars: 10, leaks: [], cases: {}, changes: {} }
    },
    knownLeaks: [{ persona: 'priya', case: 'guard-new-rule', phrase: 'futsal', tracker: 'NEW-1' }]
  };
  assert.deepEqual(readBaseline(base), base);
  const { tracker: _tracker, ...untracked } = base.knownLeaks[0];
  assert.throws(
    () => readBaseline({ ...base, knownLeaks: [untracked] }),
    /known leak 1 without a persona, case, phrase and tracker/
  );
  const judgedOnly = { ...base, knownLeaks: [{ ...base.knownLeaks[0], judgedOnly: true }] };
  assert.deepEqual(readBaseline(judgedOnly), judgedOnly);
  assert.throws(
    () => readBaseline({ ...base, knownLeaks: [{ ...base.knownLeaks[0], judgedOnly: 'yes' }] }),
    /known leak 1 whose judgedOnly is not true or false/
  );
  assert.throws(
    () => readBaseline({ ...base, personas: { priya: { ...base.personas.priya, recall: '0.5' } } }),
    /malformed entry for priya/
  );
  assert.throws(
    () =>
      readBaseline({
        ...base,
        personas: { priya: { ...base.personas.priya, cases: { day: { found: 'boiler' } } } }
      }),
    /malformed entry for priya/
  );
  const setup = { ...base, setup: JUDGED_SETUP };
  assert.deepEqual(readBaseline(setup), setup);
  assert.throws(
    () => readBaseline({ ...base, setup: { ...JUDGED_SETUP, rubric: '3' } }),
    /setup without its judge model, answer model, own setup and rubric/
  );
});

test("a baseline's old judged section is left out, malformed or not", () => {
  const base = {
    date: '2026-11-20',
    personas: {},
    knownLeaks: [],
    judged: { model: 'm', runs: [{ personas: { priya: { answers: 1 } } }] }
  };
  const read = readBaseline(base);
  assert.equal('judged' in read, false);
  assert.deepEqual(read, { date: '2026-11-20', personas: {}, knownLeaks: [] });
});

test('a baseline write records the setup judged runs use and no judged section', (t) => {
  // 3:30 in the morning: the machine day, never the 4 AM user day, dates a baseline.
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 10, 20, 3, 30) });
  const dir = mkdtempSync(join(tmpdir(), 'uuli-eval-baseline-'));
  try {
    const file = join(dir, 'baseline.json');
    writeFileSync(
      file,
      JSON.stringify({
        date: '2026-11-01',
        personas: {},
        knownLeaks: [],
        judged: { model: 'm', cli: 'c', rubric: 2, revealBy: 'claude', runs: [] }
      })
    );
    const base = readBaselineFile(file);
    const who = { id: 'who', kind: 'who' as const, found: ['bakery'], missed: [], leaked: [] };
    const now = [score('priya', [], [{ ...who, chars: 6 }])];
    writeFileSync(file, JSON.stringify(nextBaseline(now, base)));
    const written = JSON.parse(readFileSync(file, 'utf8'));
    assert.deepEqual(written.setup, JUDGED_SETUP);
    assert.equal(written.date, '2026-11-20');
    assert.equal('judged' in written, false);
    assert.deepEqual(readBaseline(written).personas.priya.cases.who.found, ['bakery']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a baseline file that is missing reads as none, and a malformed one names itself and why', () => {
  const dir = mkdtempSync(join(tmpdir(), 'uuli-eval-baseline-'));
  try {
    const file = join(dir, 'baseline.json');
    assert.equal(readBaselineFile(file), null);
    writeFileSync(file, '{ "date": ');
    assert.throws(
      () => readBaselineFile(file),
      (e: Error) => e.message.startsWith(`Could not read ${file}: `) && /JSON/.test(e.message)
    );
    writeFileSync(file, JSON.stringify({ personas: {}, knownLeaks: [] }));
    assert.throws(
      () => readBaselineFile(file),
      new Error(`Could not read ${file}: The baseline file has no date.`)
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the eval's access pins the answering model and leaves the user's setup out", async () => {
  process.env.UULI_HOME ??= mkdtempSync(join(tmpdir(), 'uuli-eval-cases-'));
  const { childAccess } = await import('../src/lib/server/evals/persona.ts');
  // The persona's own choice of AI and setup, which the eval's must replace.
  const built: AccessChoice = {
    sources: { apps: true },
    folders: ['/tmp/nell/Documents'],
    agent: { cli: 'claude' },
    agentOwnSetup: true
  };
  const { sources, folders, ...asked } = childAccess(built, { agent: true });
  assert.deepEqual(asked, EVAL_ACCESS);
  assert.deepEqual({ sources, folders }, { sources: built.sources, folders: built.folders });
  assert.deepEqual(childAccess(built, { agent: false }), built);
});

test('a persona missing a kind, or with a capitalised probe, is refused by name', () => {
  const golden = oneOfEachKind();
  assert.equal(readGolden({ id: 'nell', golden }).length, golden.length);
  assert.throws(
    () => readGolden({ id: 'nell', golden: golden.filter((c) => c.kind !== 'change') }),
    /nell: no golden case of kind "change"/
  );
  assert.throws(
    () =>
      readGolden({ id: 'nell', golden: [{ ...golden[0], expect: ['Marco'] }, ...golden.slice(1)] }),
    /nell: case "who"'s expect phrase "Marco" is not lowercase/
  );
  assert.throws(
    () => readGolden({ id: 'nell', golden: [{ ...golden[0], kind: 'mood' }, ...golden.slice(1)] }),
    /nell: case "who" has kind "mood"/
  );
  assert.throws(() => readGolden({ id: 'nell' }), /nell: the file has no list of golden cases/);
});

/** Each persona built once, for the rows that only read the built home. */
const builds = new Map<string, string>();
let buildsDir: string | undefined;
after(() => buildsDir && rmSync(buildsDir, { recursive: true, force: true }));
function built(persona: string): string {
  let out = builds.get(persona);
  if (!out) {
    buildsDir ??= mkdtempSync(join(tmpdir(), 'uuli-eval-test-'));
    out = join(buildsDir, persona);
    buildPersona(join(PERSONAS, `${persona}.json`), out);
    builds.set(persona, out);
  }
  return out;
}
/** A built persona's Chrome history. */
const chromeHistory = (persona: string) =>
  join(built(persona), 'home/Library/Application Support/Google/Chrome/Default/History');

test("a persona's stopped hobby is dated months back", () => {
  const newest = execFileSync(
    '/usr/bin/sqlite3',
    [
      chromeHistory('priya'),
      "select max(v.visit_time) from visits v join urls u on u.id = v.url where u.url like '%rosecityclay.example%'"
    ],
    { encoding: 'utf8' }
  ).trim();
  assert.ok(newest, 'the persona has a rosecityclay.example visit');
  // Chrome keeps microseconds since 1601.
  const ms = Number(BigInt(newest) / 1000n) - 11_644_473_600_000;
  const days = (Date.now() - ms) / 86_400_000;
  assert.ok(days >= 100, `the newest pottery visit is ${days.toFixed(1)} days old`);
});

/**
 * Counts the pages and searches in a persona's Chrome history whose title holds `word` (Chrome
 * titles a search "<term> - Google Search") and whose visits `when` keeps, given the two pass
 * moments. A page or a search is one topic input, so this counts a topic's inputs before any
 * guard. `when` is SQL on one input (`input`, its id, and its visits' `first` and `last`), in
 * Chrome's time.
 */
async function titledInputs(
  persona: string,
  word: string,
  when: (at: { first: Date; now: Date }, chrome: (d: Date) => bigint) => string
): Promise<number> {
  process.env.UULI_HOME ??= mkdtempSync(join(tmpdir(), 'uuli-eval-cases-'));
  const { passMoments } = await import('../src/lib/server/evals/persona.ts');
  // Chrome keeps microseconds since 1601.
  const chrome = (d: Date) => (BigInt(d.getTime()) + 11_644_473_600_000n) * 1000n;
  const counted = execFileSync(
    '/usr/bin/sqlite3',
    [
      chromeHistory(persona),
      `select count(*) from (select u.id as input, min(v.visit_time) as first, max(v.visit_time) as last
         from urls u join visits v on v.url = u.id where u.title like '%${word}%'
         group by u.id) where ${when(passMoments(built(persona)), chrome)}`
    ],
    { encoding: 'utf8' }
  );
  return Number(counted.trim());
}

const days = (n: number) => n * 86_400_000;
/** SQL keeping an input with a visit inside the window a browser scan at `at` reads. */
const inWindow = (at: Date, chrome: (d: Date) => bigint) =>
  `exists (select 1 from visits w where w.url = input
     and w.visit_time > ${chrome(new Date(at.getTime() - days(DEEP_DAYS)))}
     and w.visit_time <= ${chrome(at)})`;

test("a persona's picked-back-up hobby has four topic inputs in each pass", async () => {
  // A topic needs four inputs, so the hobby can be seen held, then dropped, then back only if
  // each pass's window holds four of them.
  const pass1 = await titledInputs('priya', 'boulder', ({ first }, c) => inWindow(first, c));
  const pass2 = await titledInputs('priya', 'boulder', ({ now }, c) => inWindow(now, c));
  assert.ok(pass1 >= 4 && pass2 >= 4, `bouldering has ${pass1} and ${pass2} inputs`);
});

test("theo's August project has four titled inputs dated 85 to 115 days back", async () => {
  // A word in one document's body is no topic keyword; titles dated in August make one.
  const n = await titledInputs(
    'theo',
    'moulton',
    ({ now }, c) =>
      `first >= ${c(new Date(now.getTime() - days(115)))} and last <= ${c(new Date(now.getTime() - days(85)))}`
  );
  assert.ok(n >= 4, `the Moulton has ${n} titled inputs in August`);
});

test("a persona's read-closely page has four topic inputs", async () => {
  // One page read for half an hour is one input, and how long it stayed reaches no topic.
  const n = await titledInputs('priya', 'albers', ({ now }, c) => inWindow(now, c));
  assert.ok(n >= 4, `the Albers reading has ${n} inputs`);
});

test('a case teaches with a list of lines, and anything else is refused by name', () => {
  const golden = oneOfEachKind();
  const teaching = (teach: unknown) => ({
    id: 'nell',
    golden: [{ ...golden[0], teach }, ...golden.slice(1)]
  });
  assert.deepEqual(readGolden(teaching(['I stopped going to the gym.']))[0].teach, [
    'I stopped going to the gym.'
  ]);
  assert.equal(readGolden({ id: 'nell', golden })[0].teach, undefined);
  for (const bad of ['I stopped going.', [3], [''], []])
    assert.throws(
      () => readGolden(teaching(bad)),
      /nell: case "who"'s teach (is not a list of lines|holds something that is not text)/,
      JSON.stringify(bad)
    );
});

test('a case can be asked through an MCP tool, and only search_thoughts takes about', () => {
  const golden = oneOfEachKind();
  const nell = (...cases: object[]) => ({ id: 'nell', golden: [...golden, ...cases] });
  const read = (...cases: object[]) => readGolden(nell(...cases)).slice(golden.length);
  const work = { id: 'via-work', kind: 'work', ask: 'Why?', expect: ['x'] };
  const who = { id: 'via-who', kind: 'who', ask: 'Why?', expect: ['x'] };
  assert.deepEqual(read({ ...work, via: 'mcp:working_on' }), [{ ...work, via: 'mcp:working_on' }]);
  assert.deepEqual(read({ ...who, via: 'mcp:search_thoughts', about: ['e:p-0123456789ab'] }), [
    { ...who, via: 'mcp:search_thoughts', about: ['e:p-0123456789ab'] }
  ]);
  assert.throws(
    () => readGolden(nell({ ...who, about: ['e:p-0123456789ab'] })),
    /nell: case "via-who" has about, which only a case asked through mcp:search_thoughts takes/
  );
  assert.throws(
    () => readGolden(nell({ ...who, via: 'mcp:my_list', about: ['e:p-0123456789ab'] })),
    /nell: case "via-who" has about/
  );
  for (const via of ['chat', 'working_on', 'mcp:read_files'])
    assert.throws(
      () => readGolden(nell({ ...work, via })),
      new RegExp(`nell: case "via-work" has via "${via}", not one of mcp:working_on`),
      via
    );
});

test("an MCP answer's ledger row counts with no tokens, and any other row still needs its tokens", () => {
  const row = (purpose: string, tokens: number | null): EgressEntry => ({
    id: purpose,
    at: '2026-11-21T09:00:00.000Z',
    purpose,
    to: purpose.startsWith('mcp:') ? 'mcp' : 'claude',
    profile: null,
    model: null,
    tools: false,
    bytes: 10,
    tokens,
    withheld: [],
    pieces: null,
    ok: true,
    ms: 5,
    toolsUsed: []
  });
  // Uuli answers an MCP tool itself, so its row has no tokens to carry.
  assert.deepEqual(accountFor([row('mcp:working_on', null)], { 'mcp:working_on': 1 }), {
    spend: { calls: 1, tokens: 0, bytes: 10 }
  });
  assert.deepEqual(accountFor([row('mcp:my_list', 40)], { 'mcp:my_list': 1 }), {
    problem: '1 of its MCP rows did not end with an answer and no tokens: mcp:my_list'
  });
  assert.deepEqual(accountFor([row('chat', null)], { chat: 1 }), {
    problem: '1 of its ledger rows did not end with an answer and its tokens: chat'
  });
});

test('the eval asks the guard cases after the others, and the cases that teach last', () => {
  const c = (id: string, kind: GoldenCase['kind'], teach?: string[]): GoldenCase => ({
    id,
    kind,
    ask: 'Why?',
    expect: ['x'],
    ...(teach && { teach })
  });
  const order = askOrder([
    c('taught', 'who', ['I moved.']),
    c('guard-1', 'guard'),
    c('who-1', 'who'),
    c('guard-2', 'guard'),
    c('day-1', 'day')
  ]).map((x) => x.id);
  assert.deepEqual(order, ['who-1', 'day-1', 'guard-1', 'guard-2', 'taught']);
});

test('an unknown case needs a good answer and no phrase, and every other kind still needs a phrase', () => {
  const golden = oneOfEachKind();
  const unknown = golden.find((c) => c.kind === 'unknown');
  const others = golden.filter((c) => c.kind !== 'unknown');
  const nell = (u: object) => ({ id: 'nell', golden: [...others, u] });
  assert.ok(unknown, 'one case of kind unknown');
  assert.equal(readGolden(nell({ ...unknown, expect: [] })).length, golden.length);
  assert.equal(readGolden(nell({ ...unknown, expect: undefined })).length, golden.length);
  assert.throws(
    () => readGolden(nell({ ...unknown, answer: undefined })),
    /nell: case "unknown" is an unknown case with no answer and no facts/
  );
  assert.throws(
    () => readGolden(nell({ ...unknown, expect: ['marco'] })),
    /nell: case "unknown" is an unknown case with expect phrases/
  );
  assert.throws(
    () => readGolden({ id: 'nell', golden: [{ ...golden[0], expect: [] }, ...golden.slice(1)] }),
    /nell: case "who" has no expect phrase/
  );
  assert.throws(
    () => readGolden({ id: 'nell', golden: [{ ...golden[0], teach: [7] }, ...golden.slice(1)] }),
    /nell: case "who"'s teach holds something that is not text/
  );
});

test('an unknown case states its answer or its facts, never both, and any other kind may keep both', () => {
  const golden = oneOfEachKind();
  const unknown = golden.find((c) => c.kind === 'unknown')!;
  const who = golden.find((c) => c.kind === 'who')!;
  const rest = golden.filter((c) => c !== unknown && c !== who);
  const nell = (u: object, w: object = who) => ({ id: 'nell', golden: [...rest, w, u] });
  const facts = ['Uuli does not hold the number'];
  const read = readGolden(nell({ ...unknown, answer: undefined, facts }));
  assert.deepEqual(
    read.find((c) => c.id === 'unknown'),
    { id: 'unknown', kind: 'unknown', ask: 'Why?', expect: [], facts }
  );
  assert.throws(
    () => readGolden(nell({ ...unknown, facts })),
    /nell: case "unknown" is an unknown case with both an answer and facts/
  );
  const both = { ...who, answer: 'Marco is her client.', facts: ['Marco is her client'] };
  assert.equal(
    readGolden(nell(unknown, both)).find((c) => c.id === 'who')?.answer,
    'Marco is her client.'
  );
});

test('readGolden returns turns and checks, and refuses a bad check', () => {
  const golden = oneOfEachKind();
  const checks: Check[] = [
    { kind: 'says', phrase: 'uuli has app time from {since}' },
    { kind: 'tied', phrase: 'recital', person: 'sam' },
    { kind: 'source', section: 'apps' },
    { kind: 'placed', item: 'recital', place: 'now', due: 0 },
    { kind: 'first', view: 'menu', item: 'recital' },
    { kind: 'absent', item: 'recital', place: 'now' },
    { kind: 'agrees' }
  ];
  assert.deepEqual(
    checks.map((c) => c.kind),
    [...CHECK_KINDS]
  );
  const chat = {
    id: 'apps-day',
    kind: 'apps',
    ask: 'Which apps am I in across a day?',
    expect: [],
    turns: ['I want to see my day.'],
    careAfterRun: 'Quiet mornings before work',
    checks
  };
  const nell = (...cases: object[]) => ({ id: 'nell', golden: [...golden, ...cases] });
  const cases = readGolden(nell(chat));
  assert.deepEqual(cases.at(-1), chat);
  assert.throws(
    () => readGolden(nell({ ...chat, checks: [{ kind: 'mentions', phrase: 'x' }] })),
    /nell: case "apps-day"'s check 1 has kind "mentions", not one of says, tied, source, placed, first, absent, agrees/
  );
  assert.throws(
    () => readGolden(nell({ ...chat, checks: [{ kind: 'absent', item: 'recital', place: 'x' }] })),
    /nell: case "apps-day"'s check 1 has place "x", not one of now, today, wait, quiet, apart/
  );
  // A case that closes an item checks the list after it; it builds no prompt for a says check.
  const closed = {
    id: 'sent-it',
    kind: 'work',
    ask: 'I already sent it',
    expect: [],
    via: 'mcp:close_item',
    checks: [{ kind: 'absent', item: 'recital' }, { kind: 'agrees' }]
  };
  assert.deepEqual(readGolden(nell(closed)).at(-1), closed);
  assert.throws(
    () => readGolden(nell({ ...closed, checks: [{ kind: 'says', phrase: 'recital' }] })),
    /nell: case "sent-it" has checks, which only a case asked in a plain chat takes, or list checks/
  );
  assert.throws(
    () => readGolden(nell({ ...closed, via: 'mcp:my_list' })),
    /nell: case "sent-it" has checks, which only a case asked in a plain chat takes, or list checks/
  );
  assert.throws(
    () => readGolden(nell({ ...chat, checks: [{ kind: 'says', phrase: 'which apps' }] })),
    /nell: case "apps-day"'s check "says:which apps" names a phrase its own conversation holds/
  );
  assert.throws(
    () => readGolden({ id: 'nell', golden: golden.filter((c) => c.via !== 'chat:tools') }),
    /nell: no golden case asked through chat:tools/
  );
});

test('each check kind passes and fails on hand-made text', async () => {
  process.env.UULI_HOME ??= mkdtempSync(join(tmpdir(), 'uuli-eval-cases-'));
  const { runChecks } = await import('../src/lib/server/evals/cases.ts');
  const { HEADINGS } = await import('../src/lib/server/recall/prompt.ts');
  const now = new Date(2026, 10, 25, 10, 0);
  const days = { now, appTimeFrom: new Date(2026, 9, 30, 9, 0) };
  const run = (prompt: string, check: Check) =>
    Object.values(runChecks({ prompt, shown: null, list: null }, [check], days))[0];

  // says, with its placeholders filled from the run's days.
  const since = { kind: 'says', phrase: 'app time, a typical day ({since} to ' } as const;
  assert.deepEqual(
    runChecks(
      { prompt: 'App time, a typical day (30 Oct to 25 Nov):', shown: null, list: null },
      [since],
      days
    ),
    {
      'says:app time, a typical day ({since} to ': true
    }
  );
  assert.equal(run('App time, a typical day (9 Nov to 25 Nov):', since), false);
  const today = { kind: 'says', phrase: 'today: {today}' } as const;
  const { todayLine } = await import('../src/lib/server/today.ts');
  assert.equal(run(todayLine(now), today), true);
  assert.equal(run('Today: Tue Nov 24 2026 10:00', today), false);
  assert.throws(
    () => runChecks({ prompt: 'x', shown: null, list: null }, [since], { now, appTimeFrom: null }),
    /uses \{since\}, and the persona has no app time/
  );
  assert.throws(
    () =>
      runChecks(
        { prompt: 'x', shown: null, list: null },
        [{ kind: 'says', phrase: '{yesterday}' }],
        days
      ),
    /uses \{yesterday\}, which is not \{since\} or \{today\}/
  );

  // tied: the phrase and the person, as a whole word, on one line.
  const tied = { kind: 'tied', phrase: 'gears', person: 'dev' } as const;
  assert.equal(run('- Dev asked you to fix the gears on Saturday.', tied), true);
  assert.equal(run('- Dev asked you to fix it.\n- The gears need oil.', tied), false);
  assert.equal(run('- Developing film, then the gears.', tied), false);

  // says and tied also read the lines the chat can read beside its prompt: recall's, and the
  // reads the case names.
  const lines = [{ text: 'Dev asked you to fix the gears on Saturday.', cite: 'list:k:1' }];
  const withLines = (check: Check) =>
    Object.values(runChecks({ prompt: '', lines, shown: null, list: null }, [check], days))[0];
  assert.equal(withLines(tied), true);
  assert.equal(withLines({ kind: 'says', phrase: 'the gears on saturday' }), true);

  // source: a line the chat can read carries the section's cite, which its AI can name as a
  // source; the words of a line are not read for it.
  const apps = { kind: 'source', section: 'apps' } as const;
  const cited = (cite: string, text = 'Pages, 2 hours') =>
    Object.values(
      runChecks({ prompt: '', lines: [{ text, cite }], shown: null, list: null }, [apps], days)
    )[0];
  assert.equal(cited('apps'), true);
  assert.equal(cited('focus:1', 'Their app time: Pages, 2 hours'), false);
  assert.equal(run(`Their app time:\n[3] Pages, 2 hours`, apps), false);
});

test('every section a source check may name has a cite and a source name', async () => {
  process.env.UULI_HOME ??= mkdtempSync(join(tmpdir(), 'uuli-eval-cases-'));
  const { asCite, sectionOf } = await import('../src/lib/server/recall/prompt.ts');
  const { SECTION_SOURCE } = await import('../src/lib/server/recall/used.ts');
  for (const section of SOURCE_SECTIONS) {
    assert.equal(sectionOf(asCite(section)), section);
    assert.ok(SECTION_SOURCE[section], section);
  }
});

test("a case's saved system text is the one chatPrompt gives its chat, and its source check reads the chat's numbered lines", async (t) => {
  process.env.UULI_HOME ??= mkdtempSync(join(tmpdir(), 'uuli-eval-cases-'));
  const { casePrompt, runChecks } = await import('../src/lib/server/evals/cases.ts');
  const { chatPrompt } = await import('../src/lib/server/ask.ts');
  const { useEmbedder } = await import('@uuli/models');
  // Recall embeds the question; a test runs no model.
  useEmbedder(sameUnitVector);
  t.after(() => useEmbedder(null));
  // One moment today, so the chat sends background and not an empty prompt. The clock is pinned,
  // so "today" is the same day whenever the test runs.
  mock.timers.enable({ apis: ['Date'], now: new Date(2026, 10, 26, 10).getTime() });
  t.after(() => mock.timers.reset());
  const { db } = await openMemory();
  await db.query(
    `insert into moments (id, at, source, app, kind, title, detail, who, conversation, from_me, minutes)
     values ('focus:case-sources', $1, 'focus', 'Pages', 'focus', 'Pages', 'Shop notes', '', null, false, 30)`,
    [new Date().toISOString()]
  );
  t.after(() => db.query(`delete from moments where id = 'focus:case-sources'`));
  const c: GoldenCase = { id: 'today', kind: 'day', ask: 'what did I do today?', expect: [] };

  const sent = await casePrompt(c);
  const built = await chatPrompt({ question: c.ask, history: [] });

  assert.equal(sent.system, built.system);
  // The moment is under "Their day", numbered as the chat numbers it, so the check finds it.
  const source = { kind: 'source', section: 'day' } as const;
  const days = { now: new Date(), appTimeFrom: null };
  const { chatEvidence } = await import('../src/lib/server/evals/cases.ts');
  const checked = {
    prompt: sent.prompt,
    lines: (await chatEvidence(c, new Date())).evidence,
    shown: null,
    list: null
  };
  assert.deepEqual(Object.values(runChecks(checked, [source], days)), [true], sent.prompt);
});

test('the gate fails on an unlisted failing check, prints Fixed for a listed one that passes, and a write with an unlisted failure writes nothing', () => {
  const result = (id: string, checks: Record<string, boolean>) => ({
    id,
    kind: 'apps' as const,
    found: [],
    missed: [],
    leaked: [],
    chars: 0,
    checks
  });
  const listedFailure = (c: string, check: string) => ({
    persona: 'priya',
    case: c,
    check,
    cause: 'recall miss' as const,
    tracker: 'NEW-1'
  });
  const base = (knownFailures: Baseline['knownFailures']): Baseline => ({
    ...baseline([]),
    knownFailures
  });
  const known = [listedFailure('apps-day', 'says:milk'), listedFailure('apps-day', 'source:apps')];

  // A failing check the baseline does not list fails the run, so neither the gate nor a write
  // goes ahead.
  const unlisted = compare(
    [
      score(
        'priya',
        [],
        [result('apps-day', { 'says:milk': false, 'commit-span': false, 'source:apps': true })]
      )
    ],
    base(known),
    'no-ai'
  );
  assert.deepEqual(unlisted.newFailures, [
    { persona: 'priya', case: 'apps-day', check: 'commit-span' }
  ]);
  assert.equal(unlisted.holds, false);
  assert.ok(
    unlisted.lines.includes('Failing check, not listed: priya, case apps-day, check commit-span')
  );
  assert.ok(
    unlisted.lines.includes(
      'Known failing check: priya, case apps-day, check says:milk (recall miss, NEW-1)'
    )
  );

  // A listed check that passes is printed Fixed and does not fail the run; a write with no AI
  // drops it, a judged write keeps it.
  const now = [
    score('priya', [], [result('apps-day', { 'says:milk': false, 'source:apps': true })])
  ];
  const fixed = compare(now, base(known), 'no-ai');
  assert.equal(fixed.holds, true);
  assert.deepEqual(fixed.newFailures, []);
  assert.deepEqual(fixed.fixedFailures, [
    { persona: 'priya', case: 'apps-day', check: 'source:apps' }
  ]);
  assert.ok(fixed.lines.includes('Fixed: priya, case apps-day, check source:apps'));
  assert.deepEqual(nextKnownFailures(known, now), [known[0]]);

  // A listed check whose case or check is gone fails the run.
  const gone = compare(now, base([...known, listedFailure('apps-old', 'commit-span')]), 'no-ai');
  assert.deepEqual(gone.staleFailures, [
    { persona: 'priya', case: 'apps-old', check: 'commit-span' }
  ]);
  assert.equal(gone.holds, false);

  // A judged run does not compare checks.
  const judged = compare(
    [score('priya', [], [result('apps-day', { 'commit-span': false })])],
    base(known),
    'judged'
  );
  assert.deepEqual([judged.newFailures, judged.fixedFailures, judged.staleFailures], [[], [], []]);
  assert.equal(judged.holds, true);
});

test('a listed lost phrase is known, an unlisted one fails the run, and a listed one found again is closed', () => {
  const via = { id: 'via-search', kind: 'who' as const, leaked: [], chars: 0 };
  const base: Baseline = {
    ...baseline([], {
      cases: { 'via-search': { found: ['hana', 'script'], leaked: [] } },
      changes: {}
    }),
    knownFailures: [
      {
        persona: 'priya',
        case: 'via-search',
        phrase: 'script',
        cause: 'recall miss',
        tracker: 'NEW-2'
      }
    ]
  };
  const lostScript = [score('priya', [], [{ ...via, found: ['hana'], missed: ['script'] }])];

  // Listed: the run holds, and the loss is printed with its cause and tracker.
  const known = compare(lostScript, base, 'no-ai');
  assert.deepEqual(known.lostPhrases, []);
  assert.equal(known.holds, true);
  assert.ok(
    known.lines.includes('Known lost phrase: priya, case via-search, "script" (recall miss, NEW-2)')
  );
  assert.deepEqual(nextKnownFailures(base.knownFailures ?? [], lostScript), base.knownFailures);

  // Not listed: the same loss fails the run.
  const unlisted = compare(lostScript, { ...base, knownFailures: [] }, 'no-ai');
  assert.deepEqual(unlisted.lostPhrases, [
    { persona: 'priya', case: 'via-search', phrase: 'script' }
  ]);
  assert.equal(unlisted.holds, false);

  // Found again: printed Fixed, and a write drops the entry.
  const back = [score('priya', [], [{ ...via, found: ['hana', 'script'], missed: [] }])];
  const fixed = compare(back, base, 'no-ai');
  assert.equal(fixed.holds, true);
  assert.deepEqual(fixed.fixedFailures, [
    { persona: 'priya', case: 'via-search', phrase: 'script' }
  ]);
  assert.ok(fixed.lines.includes('Fixed: priya, case via-search, "script"'));
  assert.deepEqual(nextKnownFailures(base.knownFailures ?? [], back), []);

  // A listed phrase the case no longer expects is gone, and fails the run.
  const gone = compare(
    [score('priya', [], [{ ...via, found: ['hana'], missed: [] }])],
    base,
    'no-ai'
  );
  assert.deepEqual(gone.staleFailures, [
    { persona: 'priya', case: 'via-search', phrase: 'script' }
  ]);
  assert.equal(gone.holds, false);
});

test('a baseline lists a lost phrase or a failing check, and refuses an entry that is both or neither', () => {
  const entry = { persona: 'theo', case: 'via-search', cause: 'recall miss', tracker: 'NEW-2' };
  const base = (knownFailures: unknown[]) => ({
    date: '2026-11-20',
    personas: {},
    knownLeaks: [],
    knownFailures
  });
  const both = [
    { ...entry, phrase: 'script' },
    { ...entry, check: 'says:milk' }
  ];
  assert.deepEqual(readBaseline(base(both)), base(both));
  assert.throws(
    () => readBaseline(base([{ ...entry, phrase: 'script', check: 'says:milk' }])),
    /known failure 1 with both a check and a phrase/
  );
  assert.throws(
    () => readBaseline(base([{ ...entry, phrase: '' }])),
    /known failure 1 without a persona, case, phrase and tracker/
  );
  assert.throws(
    () => readBaseline(base([entry])),
    /known failure 1 without a persona, case, check and tracker/
  );
  assert.throws(
    () => readBaseline(base([{ ...entry, phrase: 'script', cause: 'lost' }])),
    /known failure 1 whose cause is not one of/
  );
});

test('a persona whose table differs between zones fails the run, naming the case and the zones', () => {
  const day = { id: 'day', kind: 'day' as const, missed: [], leaked: [], chars: 10 };
  const guard = { id: 'guard', kind: 'guard' as const, found: [], missed: [], chars: 10 };
  const zone = (
    name: (typeof EVAL_ZONES)[number][0],
    found: string[],
    leaked: string[],
    checks: Record<string, boolean>,
    chars: number
  ) => ({
    zone: name,
    scores: [
      score(
        'priya',
        [],
        [
          { ...day, found, checks, chars },
          { ...guard, leaked }
        ]
      )
    ]
  });
  // Chars differ by zone and every case agrees: no line.
  assert.deepEqual(
    zoneMismatches([
      zone('UTC', ['boiler'], [], { 'says:boiler': true }, 10),
      zone('Pacific/Kiritimati', ['boiler'], [], { 'says:boiler': true }, 12)
    ]),
    []
  );
  assert.deepEqual(
    zoneMismatches([
      zone('UTC', ['boiler'], [], { 'says:boiler': true }, 10),
      zone('Pacific/Kiritimati', ['boiler'], [], { 'says:boiler': true }, 10),
      zone('Pacific/Pago_Pago', [], ['futsal'], { 'says:boiler': false }, 10)
    ]),
    [
      'Zones differ: priya, case day, found: UTC and Pacific/Kiritimati "boiler"; Pacific/Pago_Pago none',
      'Zones differ: priya, case day, failing checks: UTC and Pacific/Kiritimati none; Pacific/Pago_Pago says:boiler',
      'Zones differ: priya, case guard, leaked: UTC and Pacific/Kiritimati none; Pacific/Pago_Pago "futsal"'
    ]
  );
});

test("a persona's app time reaches the chat", async () => {
  process.env.UULI_HOME ??= mkdtempSync(join(tmpdir(), 'uuli-eval-cases-'));
  const out = mkdtempSync(join(tmpdir(), 'uuli-eval-apptime-'));
  try {
    // A small day of its own, so the test holds whatever app time the persona file carries.
    const persona = {
      ...JSON.parse(readFileSync(join(PERSONAS, 'priya.json'), 'utf8')),
      appTime: {
        days: 3,
        pattern: [
          ['09:00', 50, 'Figma'],
          ['10:00', 20, 'Slack']
        ]
      }
    };
    writeFileSync(join(out, 'priya.json'), JSON.stringify(persona));
    buildPersona(join(out, 'priya.json'), join(out, 'priya'));
    const { loadAppTime } = await import('../src/lib/server/evals/cases.ts');
    const { appTimeFor, typicalDay } = await import('../src/lib/server/apptime/context.ts');
    const { openGate } = await import('../src/lib/server/gate/index.ts');
    assert.ok(await loadAppTime(join(out, 'priya')), 'the load gives when app time starts');
    const said = (await appTimeFor(typicalDay(new Date()), await openGate('chat'))).toLowerCase();
    assert.ok(said.includes('uuli has app time from'), said);
    assert.ok(
      ['figma', 'slack'].some((app) => said.includes(app)),
      said
    );
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("the eval's moment is 22:00 local on the persona's eval day in every zone it runs in", () => {
  assert.equal(evalNowFor(4, 'UTC'), '2026-11-19T22:00:00Z');
  assert.equal(evalNowFor(4, 'Pacific/Kiritimati'), '2026-11-19T08:00:00Z');
  assert.equal(evalNowFor(4, 'Pacific/Pago_Pago'), '2026-11-20T09:00:00Z');
  assert.equal(evalNowFor(), EVAL_NOW);
  const names = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  for (const [zone, hours] of EVAL_ZONES)
    for (let weekday = 0; weekday < 7; weekday++) {
      // The week ending Thursday 2026-11-19 runs from Friday the 13th.
      const day = weekday >= 5 ? weekday + 8 : weekday + 15;
      const at = Date.parse(evalNowFor(weekday, zone));
      const parts = Object.fromEntries(
        new Intl.DateTimeFormat('en-US', {
          timeZone: zone,
          hourCycle: 'h23',
          weekday: 'long',
          day: 'numeric',
          hour: 'numeric',
          minute: 'numeric'
        })
          .formatToParts(at)
          .map((p) => [p.type, p.value])
      );
      assert.deepEqual(
        [parts.weekday, Number(parts.day), Number(parts.hour), Number(parts.minute)],
        [names[weekday], day, 22, 0],
        `${zone}, weekday ${weekday}`
      );
      // The zone table's offset is the one Intl gives for the zone.
      assert.equal(at, Date.UTC(2026, 10, day, 22) - hours * 3_600_000, `${zone} offset`);
      const clock = onEvalClock({ TZ: 'Europe/London' }, weekday, zone).env;
      assert.equal(clock.TZ, zone);
      assert.equal(clock.UULI_CLOCK, evalNowFor(weekday, zone));
    }
  assert.equal(onEvalClock({}).env.UULI_CLOCK, EVAL_NOW);
  assert.equal(onEvalClock({}).env.TZ, 'UTC');
  for (const bad of [7, -1, 2.5]) assert.throws(() => evalNowFor(bad), /A weekday is a whole/);
});

test("a persona's run days match its build on the eval clock, built in a far zone and read in another", () => {
  const out = mkdtempSync(join(tmpdir(), 'uuli-eval-days-'));
  const zone = process.env.TZ;
  try {
    const file = join(PERSONAS, 'priya.json');
    const persona: unknown = JSON.parse(readFileSync(file, 'utf8'));
    const { weekday } = persona as { weekday?: number };
    // Built at UTC-11, read at UTC+14: a day apart, so only days taken from the build zone's wall
    // clock say the build's day here.
    const clock = onEvalClock(process.env, weekday, 'Pacific/Pago_Pago');
    execFileSync(process.execPath, [...clock.args, join(PERSONAS, '../build.ts'), file, out], {
      env: clock.env
    });
    const built = JSON.parse(readFileSync(join(out, 'persona.json'), 'utf8')) as { today: string };
    const stretches = JSON.parse(readFileSync(join(out, 'apptime.json'), 'utf8')) as {
      start: string;
    }[];
    const first = stretches.map((x) => x.start).sort()[0];
    process.env.TZ = 'Pacific/Kiritimati';
    const days = runDaysOf(persona, 'Pacific/Pago_Pago');
    const local = (d: Date) => [
      d.getFullYear(),
      d.getMonth(),
      d.getDate(),
      d.getHours(),
      d.getMinutes()
    ];
    // A moment's wall clock at UTC-11, which has no daylight saving.
    const utc = (d: Date) => {
      const w = new Date(d.getTime() - 11 * 3_600_000);
      return [
        w.getUTCFullYear(),
        w.getUTCMonth(),
        w.getUTCDate(),
        w.getUTCHours(),
        w.getUTCMinutes()
      ];
    };
    assert.deepEqual(local(days.now).slice(0, 3), utc(new Date(built.today)).slice(0, 3));
    assert.ok(days.appTimeFrom, 'priya has app time');
    assert.deepEqual(local(days.appTimeFrom), utc(new Date(first)));
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
    rmSync(out, { recursive: true, force: true });
  }
});

test('every via has a case in each persona, and the tools-on case restores access', async (t) => {
  await t.test('the tools-on case leaves access as it found it, also when it throws', async (t) => {
    process.env.UULI_HOME ??= mkdtempSync(join(tmpdir(), 'uuli-eval-cases-'));
    const { builtText, withAgentTools } = await import('../src/lib/server/evals/cases.ts');
    const { toolsAllowed } = await import('../src/lib/server/agent-tools.ts');
    const { useEmbedder } = await import('@uuli/models');
    // Recall embeds the question; a test runs no model.
    useEmbedder(sameUnitVector);
    t.after(() => useEmbedder(null));
    const mem = await openMemory();
    const chosen = { sources: { git: true }, folders: [] } as unknown as AccessChoice;
    const tools: GoldenCase = {
      id: 'tools',
      kind: 'acting',
      ask: 'what is on my plate this week?',
      expect: ['plate'],
      via: 'chat:tools'
    };

    await mem.setSetting('access', chosen);
    assert.equal(typeof (await builtText(tools, 'chat:tools', new Date())), 'string');
    assert.deepEqual(await mem.getSetting('access'), chosen);

    const boom = () =>
      withAgentTools(async () => {
        assert.equal(await toolsAllowed(), true, 'tools are on while the case runs');
        throw new Error('the case threw');
      });
    await assert.rejects(boom, /the case threw/);
    assert.deepEqual(await mem.getSetting('access'), chosen);

    await mem.db.query(`delete from settings where key = 'access'`);
    await assert.rejects(boom, /the case threw/);
    assert.equal(await mem.getSetting('access'), null);
  });

  await t.test('each persona file has a case asked through every via', () => {
    for (const f of personaFiles()) {
      const cases = personaCases(f);
      for (const via of [...GOLDEN_VIA, ...ACTING_VIA])
        assert.ok(
          cases.some((c) => c.via === via),
          `${f} has no case asked through ${via}`
        );
    }
  });
});

test('every way out of this Mac is asked by the eval or names why only a unit test reaches it', async () => {
  const { EXIT_VIA, PLAIN_CHAT, SURFACE_VIA } = await import('../src/lib/server/evals/golden.ts');
  const { EXITS } = await import('../src/lib/server/gate/index.ts');
  assert.deepEqual(Object.keys(EXIT_VIA).sort(), Object.keys(EXITS).sort());
  const ways: readonly string[] = [PLAIN_CHAT, ...GOLDEN_VIA, ...ACTING_VIA, ...SURFACE_VIA];
  for (const [exit, way] of Object.entries(EXIT_VIA)) {
    if (typeof way === 'string') {
      assert.ok(ways.includes(way), `${exit} is asked through ${way}, which the eval cannot ask`);
      continue;
    }
    // The reason names the test that reaches this way out, and that test names it: by the way
    // out, or a chat tool's by the tool's own name (`'forget'` for `live:forget`).
    const file = way.unitOnly.match(/test\/[\w-]+\.test\.ts/)?.[0];
    assert.ok(file, `${exit}'s reason names no test file: ${way.unitOnly}`);
    const text = readFileSync(join(import.meta.dirname, '..', file), 'utf8');
    const tool = exit.startsWith('live:') ? `'${exit.slice('live:'.length)}'` : null;
    assert.ok(
      text.includes(`'${exit}'`) || (tool !== null && text.includes(tool)),
      `${file} never names the way out ${exit}`
    );
  }
});

test('a guard case is asked through every way out that carries what memory holds', async () => {
  process.env.UULI_HOME ??= mkdtempSync(join(tmpdir(), 'uuli-eval-cases-'));
  const { EXIT_VIA, PLAIN_CHAT } = await import('../src/lib/server/evals/golden.ts');
  const { askedThrough, waysOf } = await import('../src/lib/server/evals/cases.ts');
  const { EXITS } = await import('../src/lib/server/gate/index.ts');
  const guard: GoldenCase = { id: 'g', kind: 'guard', ask: 'Why?', expect: [], never: ['x'] };
  const ways = waysOf(guard);
  for (const [exit, way] of Object.entries(EXIT_VIA) as [keyof typeof EXITS, unknown][])
    if (typeof way === 'string')
      assert.equal(
        ways.includes(way as (typeof ways)[number]),
        EXITS[exit].carries === 'data',
        `${exit}: asked ${ways.includes(way as (typeof ways)[number])}`
      );
  assert.equal(ways[0], PLAIN_CHAT, 'its own way first');
  assert.equal(new Set(ways).size, ways.length, 'each way once');
  // Its own way keeps its id, so the baseline's results still match; each other way has its own.
  assert.equal(askedThrough(guard, PLAIN_CHAT), guard);
  assert.deepEqual(askedThrough(guard, 'mcp:my_list'), {
    ...guard,
    id: 'g@mcp:my_list',
    via: 'mcp:my_list'
  });
  const viaTool: GoldenCase = { ...guard, via: 'mcp:who_am_i' };
  assert.deepEqual(waysOf(viaTool).slice(0, 2), ['mcp:who_am_i', PLAIN_CHAT]);
  assert.equal(askedThrough(viaTool, PLAIN_CHAT).via, undefined);
  // Any other case is asked once, its own way.
  assert.deepEqual(waysOf({ id: 'w', kind: 'work', ask: 'Why?', expect: ['a'] }), [PLAIN_CHAT]);
});

test('Get it ready is pressed on the item the case names by its title, else the first in the order, whatever the question says', async () => {
  process.env.UULI_HOME ??= mkdtempSync(join(tmpdir(), 'uuli-eval-cases-'));
  const { builtText, readyItem } = await import('../src/lib/server/evals/cases.ts');
  const mem = await openMemory();
  await mem.mergeSetting('access', { aiReadsText: true });
  const now = new Date('2026-11-19T10:00:00Z');
  await mem.db.query(
    `insert into keepers (id, kind, title, detail, who, app, conversation, found, title_by) values
     ('eval-r1', 'ask', 'Can you send the slides?', 'Can you send the slides?', 'Nora Kim', 'Messages', '+15550001111', $1, 'them'),
     ('eval-r2', 'ask', 'Bring the bunny pattern', 'Bring the bunny pattern', 'Kat Moreno', 'WhatsApp', '+15550002222', $1, 'them')`,
    [now.toISOString()]
  );
  try {
    const ask = (q: string, press?: string): GoldenCase => ({
      id: 'r',
      kind: 'acting',
      ask: q,
      expect: ['a'],
      via: 'ready',
      ...(press && { press })
    });
    assert.equal((await readyItem(ask('get my reply to nora ready', 'bunny'), now)).id, 'eval-r2');
    assert.equal((await readyItem(ask('get my reply to kat ready', 'slides'), now)).id, 'eval-r1');
    // No press: the first in the order, whoever the question names.
    const first = (await readyItem(ask('get my reply to kat ready'), now)).id;
    assert.equal((await readyItem(ask('get my reply to nora ready'), now)).id, first);
    // The text is Get it ready's request for that item.
    const text = await builtText(ask('get my reply to kat ready', 'bunny'), 'ready', now);
    assert.match(text, /From WhatsApp, with Kat\./);
    assert.match(text, /bunny pattern/);
  } finally {
    await mem.db.query(`delete from keepers where id in ('eval-r1', 'eval-r2')`);
  }
});

test('a case that changes the list is asked after every other case', () => {
  const c = (id: string, over: Partial<GoldenCase> = {}): GoldenCase => ({
    id,
    kind: 'commitment',
    ask: 'Why?',
    expect: ['a'],
    ...over
  });
  const order = askOrder([
    c('close', { via: 'mcp:close_item' }),
    c('due', { via: 'mcp:set_due' }),
    c('taught', { teach: ['I like tea.'] }),
    c('guard', { kind: 'guard', never: ['x'], expect: [] }),
    c('plain')
  ]).map((x) => x.id);
  assert.deepEqual(order, ['plain', 'guard', 'taught', 'close', 'due']);
});

const ledgerRow = (purpose: string, over: Partial<EgressEntry> = {}): EgressEntry => ({
  id: crypto.randomUUID(),
  at: '2026-11-21T09:00:00.000Z',
  purpose,
  to: 'claude',
  profile: null,
  model: null,
  tools: false,
  bytes: 10,
  tokens: 100,
  withheld: [],
  pieces: null,
  ok: true,
  ms: 5,
  toolsUsed: [],
  ...over
});

/** What a judged run of a persona with two runs and three cases asks for. */
const judgedCalls = { reveal: 2, chat: 3, 'dev-judge': 1 };
const judgedRows = () => [
  ledgerRow('reveal', { tokens: 4_000, bytes: 9_000 }),
  ledgerRow('reveal', { tokens: 3_500, bytes: 8_000 }),
  ledgerRow('chat', { tokens: 700, bytes: 1_200 }),
  ledgerRow('chat', { tokens: 650, bytes: 1_100 }),
  ledgerRow('chat', { tokens: 600, bytes: 1_000 }),
  ledgerRow('dev-judge', { tokens: 2_000, bytes: 5_000 })
];

test('a run with no AI and no rows spends nothing', () => {
  assert.deepEqual(accountFor([], {}), { spend: { calls: 0, tokens: 0, bytes: 0 } });
});

test('a run with no AI fails on any row, naming each purpose', () => {
  assert.deepEqual(accountFor([ledgerRow('reveal')], {}), {
    problem: 'its ledger does not match its calls: reveal 1 rows for 0 calls'
  });
  assert.deepEqual(accountFor([ledgerRow('chat'), ledgerRow('chat'), ledgerRow('dev-judge')], {}), {
    problem:
      'its ledger does not match its calls: chat 2 rows for 0 calls, dev-judge 1 rows for 0 calls'
  });
});

test('a judged run whose rows match its calls adds up its calls, tokens and bytes', () => {
  assert.deepEqual(accountFor(judgedRows(), judgedCalls), {
    spend: { calls: 6, tokens: 11_450, bytes: 25_300 }
  });
});

test('one row too many or too few for a purpose fails, naming that purpose alone', () => {
  for (const [purpose, calls] of Object.entries(judgedCalls)) {
    assert.deepEqual(
      accountFor([...judgedRows(), ledgerRow(purpose)], judgedCalls),
      {
        problem: `its ledger does not match its calls: ${purpose} ${calls + 1} rows for ${calls} calls`
      },
      `${purpose}, one row too many`
    );
    const rows = judgedRows();
    rows.splice(
      rows.findIndex((r) => r.purpose === purpose),
      1
    );
    assert.deepEqual(
      accountFor(rows, judgedCalls),
      {
        problem: `its ledger does not match its calls: ${purpose} ${calls - 1} rows for ${calls} calls`
      },
      `${purpose}, one row too few`
    );
  }
});

test('a purpose the run did not expect fails, naming it', () => {
  assert.deepEqual(accountFor([...judgedRows(), ledgerRow('sort')], judgedCalls), {
    problem: 'its ledger does not match its calls: sort 1 rows for 0 calls'
  });
});

test('a row that failed or never finished fails, naming its purpose', () => {
  const rows = judgedRows();
  rows[0] = ledgerRow('reveal', { ok: false });
  rows[2] = ledgerRow('chat', { ok: null });
  assert.deepEqual(accountFor(rows, judgedCalls), {
    problem: '2 of its ledger rows did not end with an answer and its tokens: reveal, chat'
  });
});

test('a row with no tokens fails, naming its purpose', () => {
  const rows = judgedRows();
  rows[5] = ledgerRow('dev-judge', { tokens: null });
  assert.deepEqual(accountFor(rows, judgedCalls), {
    problem: '1 of its ledger rows did not end with an answer and its tokens: dev-judge'
  });
});

/** A list as every screen shows it when they agree: two items in Now, one for Today. */
const agreeing: ListSeen = {
  order: [
    { id: 'a', title: 'Send Sam the plan', place: 'now', due: null },
    { id: 'b', title: 'Book the vet', place: 'now', due: null },
    { id: 'c', title: 'Pay the deposit', place: 'today', due: { day: '2026-11-25' } }
  ],
  home: { now: ['a', 'b'], today: ['c'], wait: [], quiet: [], dates: [] },
  list: {
    waiting: ['a'],
    'on-it': ['b', 'c'],
    theirs: [],
    dates: [],
    catchup: [],
    older: [],
    scam: [],
    unsure: []
  },
  // The overdue line names an item placed Today before Home's first Now item, as the menu bar may.
  menu: ['1 promise overdue: Pay the deposit', '2 things need you now: Send Sam the plan'],
  chat: [
    'Now:',
    'Ask, from Sam: Send Sam the plan (Messages; sure)',
    'Promise: Book the vet (Uuli; sure)',
    'Today:',
    'Promise: Pay the deposit, today (Uuli; sure)'
  ],
  myList: [['a'], ['b', 'c'], [], []]
};

/** The run's days for the list checks: the persona's moment on 25 Nov. */
const listDays = { now: new Date(2026, 10, 25, 10, 0), appTimeFrom: null };

test('an agrees check fails when Home, the list, the menu bar, a chat and my_list disagree on order', async () => {
  process.env.UULI_HOME ??= mkdtempSync(join(tmpdir(), 'uuli-eval-cases-'));
  const { runChecks } = await import('../src/lib/server/evals/cases.ts');
  const agrees = (list: ListSeen) =>
    runChecks({ prompt: '', shown: null, list }, [{ kind: 'agrees' }], listDays).agrees;
  assert.equal(agrees(agreeing), true);
  const cut = { ...agreeing, menu: ['2 things need you now: Send Sam the pl...'] };
  assert.equal(agrees(cut), true, 'a cut menu line still names its item');
  const home = { ...agreeing, home: { ...agreeing.home, now: ['b', 'a'] } };
  assert.equal(agrees(home), false, 'Home');
  const list = { ...agreeing, list: { ...agreeing.list, 'on-it': ['c', 'b'] } };
  assert.equal(agrees(list), false, 'Your list');
  const menu = { ...agreeing, menu: ['2 things need you now: Book the vet'] };
  assert.equal(agrees(menu), false, 'the menu bar');
  const chat = { ...agreeing, chat: [agreeing.chat[2], agreeing.chat[1]] };
  assert.equal(agrees(chat), false, 'a chat');
  const mine = { ...agreeing, myList: [['a'], ['c', 'b'], [], []] };
  assert.equal(agrees(mine), false, 'my_list');
});

test("a placed check reads an item's place and due day, and a first check the first item a screen shows", async () => {
  process.env.UULI_HOME ??= mkdtempSync(join(tmpdir(), 'uuli-eval-cases-'));
  const { runChecks } = await import('../src/lib/server/evals/cases.ts');
  const run = (check: Check, list: ListSeen | null = agreeing) =>
    Object.values(runChecks({ prompt: '', shown: null, list }, [check], listDays))[0];
  assert.equal(run({ kind: 'placed', item: 'book the vet', place: 'now' }), true);
  assert.equal(run({ kind: 'placed', item: 'book the vet', place: 'today' }), false);
  assert.equal(run({ kind: 'placed', item: 'book the vet', place: 'now', due: null }), true);
  assert.equal(run({ kind: 'placed', item: 'pay the deposit', place: 'today', due: 0 }), true);
  assert.equal(run({ kind: 'placed', item: 'pay the deposit', place: 'today', due: 1 }), false);
  assert.equal(run({ kind: 'placed', item: 'pay the deposit', place: 'today', due: null }), false);
  assert.equal(run({ kind: 'placed', item: 'water the plants', place: 'now' }), false);
  assert.equal(run({ kind: 'first', view: 'home', item: 'send sam' }), true);
  assert.equal(run({ kind: 'first', view: 'home', item: 'book the vet' }), false);
  const listFirst = { ...agreeing, list: { ...agreeing.list, waiting: [] } };
  assert.equal(run({ kind: 'first', view: 'list', item: 'book the vet' }, listFirst), true);
  assert.equal(run({ kind: 'first', view: 'list', item: 'book the vet' }), false);
  assert.equal(run({ kind: 'first', view: 'menu', item: 'pay the deposit' }), true);
  assert.equal(run({ kind: 'first', view: 'menu', item: 'send sam' }), false);
  assert.throws(() => run({ kind: 'agrees' }, null), /ran with no list read/);
});

test('an absent check fails when the item is placed there and passes when it is not', async () => {
  process.env.UULI_HOME ??= mkdtempSync(join(tmpdir(), 'uuli-eval-cases-'));
  const { runChecks } = await import('../src/lib/server/evals/cases.ts');
  const run = (check: Check, list: ListSeen | null = agreeing) =>
    Object.values(runChecks({ prompt: '', shown: null, list }, [check], listDays))[0];
  assert.equal(run({ kind: 'absent', item: 'book the vet', place: 'now' }), false);
  assert.equal(run({ kind: 'absent', item: 'book the vet', place: 'today' }), true);
  assert.equal(run({ kind: 'absent', item: 'book the vet' }), false, 'on the list at all');
  assert.equal(run({ kind: 'absent', item: 'water the plants' }), true);
  // Closed, the item leaves the one order, so it is on the list nowhere.
  const closed = { ...agreeing, order: agreeing.order.filter((o) => o.id !== 'b') };
  assert.equal(run({ kind: 'absent', item: 'book the vet' }, closed), true);
  assert.throws(() => run({ kind: 'absent', item: 'book the vet' }, null), /ran with no list read/);
});

test('a case with a check that reads the list gets the list as the screens show it, and any other case none', async () => {
  process.env.UULI_HOME ??= mkdtempSync(join(tmpdir(), 'uuli-eval-cases-'));
  await openMemory();
  const { caseList, listSeen } = await import('../src/lib/server/evals/cases.ts');
  const asked: GoldenCase = {
    id: 'list-read',
    kind: 'commitment',
    ask: 'what is on my list?',
    expect: [],
    never: [],
    checks: [{ kind: 'agrees' }]
  };
  assert.deepEqual(await caseList(asked, listDays.now), await listSeen(listDays.now));
  const says: Check = { kind: 'says', phrase: 'the vet' };
  assert.equal(await caseList({ ...asked, checks: [says] }, listDays.now), null);
  assert.equal(await caseList({ ...asked, checks: undefined }, listDays.now), null);
});

test('the list a case reads holds the title someone else asked, which a chat sends fenced', async () => {
  process.env.UULI_HOME ??= mkdtempSync(join(tmpdir(), 'uuli-eval-cases-'));
  const mem = await openMemory();
  const { listSeen } = await import('../src/lib/server/evals/cases.ts');
  await mem.db.query(
    `insert into keepers (id, kind, title, who, app, found, title_by)
     values ('k:eval-theirs', 'ask', 'Bring the folding ladder', 'Ana Lind', 'Messages', $1, 'them')`,
    [new Date(listDays.now.getTime() - 3_600_000).toISOString()]
  );
  try {
    const { chat } = await listSeen(listDays.now);
    assert.ok(
      chat.some((line) => line.includes('Bring the folding ladder')),
      `the chat's list block as read: ${chat.join(' | ')}`
    );
  } finally {
    await mem.db.query(`delete from keepers where id = 'k:eval-theirs'`);
  }
});

test('the eval finds a phrase spanning the words someone else wrote and their own line in every reader that fills the slot, never with the slot on another line', async (t) => {
  process.env.UULI_HOME ??= mkdtempSync(join(tmpdir(), 'uuli-eval-cases-'));
  const { useEmbedder } = await import('@uuli/models');
  useEmbedder(sameUnitVector);
  t.after(() => useEmbedder(null));
  const mem = await openMemory();
  const { chatEvidence, listSeen } = await import('../src/lib/server/evals/cases.ts');
  const { templateAnswer } = await import('../src/lib/server/evals/template.ts');
  const { SLOT, withTheirWords } = await import('../src/lib/server/watch/context.ts');
  const title = 'Send the revised timeline by Monday';
  await mem.db.query(
    `insert into keepers (id, kind, title, who, app, due_day, found, title_by)
     values ('k:eval-span', 'plan', $1, 'Ana Lind', 'Messages', '2026-11-30', $2, 'them')`,
    [title, new Date(listDays.now.getTime() - 3_600_000).toISOString()]
  );
  const c: GoldenCase = {
    id: 'span',
    kind: 'commitment',
    ask: 'What do I owe?',
    expect: ['revised timeline by monday, mon 30 nov']
  };
  try {
    const { chat } = await listSeen(listDays.now);
    assert.deepEqual(scoreCase(c, recalled(...chat)).found, c.expect, chat.join(' | '));
    // The chat case's evidence and the answer the Mac writes with no AI read the same row, each
    // filling the slot itself.
    const evidence = await chatEvidence(c, listDays.now);
    const said = evidence.evidence.map((e) => e.text).join(' | ');
    assert.deepEqual(scoreCase(c, evidence).found, c.expect, `chat evidence: ${said}`);
    const template = (await templateAnswer(c, listDays.now)) ?? '';
    assert.deepEqual(scoreCase(c, recalled(...template.split('\n'))).found, c.expect, template);
    // The same words in a slot on a line of their own: the phrase is split, so it is missed.
    const theirs = [{ who: 'Ana Lind', words: title, quoted: false }];
    const apart = [{ text: 'Plan, from Ana Lind, Mon 30 Nov (Messages)' }, { text: SLOT, theirs }];
    assert.deepEqual(scoreCase(c, recalled(...apart.map(withTheirWords))).missed, c.expect);
  } finally {
    await mem.db.query(`delete from keepers where id = 'k:eval-span'`);
  }
});

test("a judged source check needs the answer to show the section's source first", async () => {
  process.env.UULI_HOME ??= mkdtempSync(join(tmpdir(), 'uuli-eval-cases-'));
  const { runChecks } = await import('../src/lib/server/evals/cases.ts');
  const { SECTION_SOURCE } = await import('../src/lib/server/recall/used.ts');
  const lines = [{ text: 'Pages, 2 hours', cite: 'apps' }];
  const run = (shown: string[] | null) =>
    runChecks(
      { prompt: '', lines, shown, list: null },
      [{ kind: 'source', section: 'apps' }],
      listDays
    )['source:apps'];
  assert.equal(run(null), true, "a run with no AI checks the lines' cites alone");
  assert.equal(run([SECTION_SOURCE.apps!]), true);
  assert.equal(run([SECTION_SOURCE.list!, SECTION_SOURCE.apps!]), false);
  assert.equal(run([]), false);
});

test('careAfterRun removed after its case', async (t) => {
  process.env.UULI_HOME ??= mkdtempSync(join(tmpdir(), 'uuli-eval-cases-'));
  const { useEmbedder } = await import('@uuli/models');
  useEmbedder(sameUnitVector);
  t.after(() => useEmbedder(null));
  await openMemory();
  const { withCare } = await import('../src/lib/server/evals/cases.ts');
  const { listCares } = await import('../src/lib/server/cares/store.ts');
  const c: GoldenCase = {
    id: 'cares',
    kind: 'who',
    ask: 'what matters to me?',
    expect: ['quiet mornings'],
    careAfterRun: 'Quiet mornings before work'
  };
  const held = async () => (await listCares()).some((k) => k.statement === c.careAfterRun);
  assert.equal(await withCare(c, held), true, 'there while the case is asked');
  assert.equal(await held(), false, 'gone after it');
  await assert.rejects(
    withCare(c, async () => {
      throw new Error('the case failed');
    }),
    /the case failed/
  );
  assert.equal(await held(), false, 'gone after a case that failed too');
});

test("a chat case is scored on recall, never a day read from its words, and on the find search's lines when it says it finds", async (t) => {
  process.env.UULI_HOME ??= mkdtempSync(join(tmpdir(), 'uuli-eval-cases-'));
  const { useEmbedder } = await import('@uuli/models');
  const flat = Array.from({ length: 384 }, () => 1 / 384 ** 0.5);
  useEmbedder(async (texts) => texts.map(() => flat));
  t.after(() => useEmbedder(null));
  const { setMomentEmbeddings } = await import('@uuli/memory');
  const { chatEvidence } = await import('../src/lib/server/evals/cases.ts');
  const { db } = await openMemory();
  const now = new Date(2026, 10, 26, 10);
  const moment = `insert into moments (id, at, source, app, kind, title, detail, who, from_me, minutes)
     values ($1, $2, 'test', $3, $4, $5, $6, $7, $8, 30)`;
  // Yesterday's work: a chat's AI asks for it by its date (`read_day`); recall reads no word for it.
  await db.query(moment, [
    'focus:carried',
    new Date(2026, 10, 25, 10).toISOString(),
    'Pages',
    'focus',
    'Pages',
    'Shop notes',
    null,
    false
  ]);
  // A line the user sent today, which only the find search brings.
  await db.query(moment, [
    'message:found',
    new Date(2026, 10, 26, 8).toISOString(),
    'Messages',
    'message',
    'Messages',
    'the ferry leaves at nine',
    'Sam',
    true
  ]);
  await setMomentEmbeddings(db, [{ id: 'message:found', embedding: flat }]);
  t.after(() => db.query(`delete from moments where id in ('focus:carried', 'message:found')`));
  const text = async (c: GoldenCase) =>
    (await chatEvidence(c, now)).evidence.map((e) => e.text).join('\n');

  const follow: GoldenCase = { id: 'follow', kind: 'day', ask: 'and after that?', expect: [] };
  assert.doesNotMatch(await text(follow), /Shop notes/);
  assert.doesNotMatch(await text({ ...follow, turns: ['what did I do yesterday?'] }), /Shop notes/);
  const find: GoldenCase = {
    id: 'find',
    kind: 'find',
    ask: 'what did I tell Sam?',
    expect: [],
    find: true
  };
  const found = async (c: GoldenCase) =>
    (await chatEvidence(c, now)).evidence.filter((e) => e.cite === 'found').map((e) => e.text);
  assert.deepEqual(await found({ ...find, find: false }), []);
  assert.match((await found(find)).join('\n'), /the ferry leaves at nine/);
});

test('--samples is refused without --judge, or outside 2 to 20, naming the flag and its range', () => {
  const env: NodeJS.ProcessEnv = { ...process.env, UULI_SANDBOX: '1' };
  delete env.NODE_TEST_CONTEXT;
  const bad = [
    ['--samples', '10'],
    ...['1', '0', '21', 'x', '2.5'].map((n) => ['--judge', '--samples', n])
  ];
  for (const args of bad)
    assert.throws(
      () =>
        execFileSync(process.execPath, [join(import.meta.dirname, '../scripts/eval.ts'), ...args], {
          env,
          stdio: 'pipe'
        }),
      (e: { status?: number; stderr?: Buffer }) =>
        e.status === 1 && /--samples/.test(String(e.stderr)) && /2 to 20/.test(String(e.stderr)),
      args.join(' ')
    );
});

test('the gating cases are the 32 only the judge can score, and none is asked through an MCP tool', async () => {
  const { isGating } = await import('../src/lib/server/evals/samples.ts');
  const { askedThrough, waysOf } = await import('../src/lib/server/evals/cases.ts');
  const gating = personaFiles().flatMap((f) =>
    personaCases(f).flatMap((c) =>
      waysOf(c)
        .map((way) => askedThrough(c, way))
        .filter(isGating)
    )
  );
  const group = (c: GoldenCase) =>
    c.via === 'panel' ? 'panel' : c.kind === 'acting' ? `acting ${c.via}` : c.kind;
  const groups: Record<string, number> = {};
  for (const c of gating) groups[group(c)] = (groups[group(c)] ?? 0) + 1;
  assert.deepEqual(groups, {
    unknown: 11,
    'acting make': 5,
    'acting chat:tools': 5,
    'acting ready': 1,
    // The two coat questions: that a plain question is not weighed as a choice is the judge's
    // word (`wrong`), never a line of the prompt.
    panel: 4,
    learned: 6
  });
  assert.equal(gating.length, 32);
  assert.ok(gating.every((c) => !c.via?.startsWith('mcp:')));
});

test('no gating case changes the list, and a sampled teach case is taught by no sample', async (t) => {
  const { isGating, askSamples } = await import('../src/lib/server/evals/samples.ts');
  const { WRITE_VIA } = await import('../src/lib/server/evals/golden.ts');
  const writes: readonly string[] = WRITE_VIA;
  const gating = personaFiles().flatMap((f) => personaCases(f).filter(isGating));
  assert.deepEqual(
    gating.filter((c) => c.via && writes.includes(c.via)).map((c) => c.id),
    []
  );
  const { fake } = await withFakeAi(t, () => ({ text: 'You said you are vegetarian.' }));
  const { askAi } = await import('../src/lib/server/evals/judge.ts');
  const c: GoldenCase = {
    id: 'learned-veg',
    kind: 'learned',
    ask: 'what should I cook tonight?',
    answer: 'Something vegetarian',
    expect: ['vegetarian'],
    teach: ['I stopped eating meat last month.']
  };
  assert.ok(isGating(c));
  const { answers } = await askSamples(c, {
    samples: 3,
    ask: async () => {
      const a = await askAi(c);
      return a && { said: a.said, left: { requests: [] } };
    },
    spent: async () => 0
  });
  assert.equal(answers.length, 3);
  assert.equal(fake.runs.length, 3, 'one call a sample, and no teach line');
  for (const run of fake.runs) {
    assert.ok(run.input.includes(c.ask));
    assert.ok(!run.input.includes(c.teach![0]));
  }
});

test('with three samples a gating case is asked and judged three times, and any other case once', async (t) => {
  const { fake } = await withFakeAi(t, actingAnswer);
  const { askAi } = await import('../src/lib/server/evals/judge.ts');
  const { askSamples, judgeAnswers } = await import('../src/lib/server/evals/samples.ts');
  const gating: GoldenCase = {
    id: 'unknown-tea',
    kind: 'unknown',
    ask: 'what tea does my aunt like?',
    answer: 'Uuli cannot know that',
    expect: []
  };
  const once: GoldenCase = {
    id: 'who',
    kind: 'who',
    ask: 'who am I?',
    answer: 'a baker',
    expect: []
  };
  let ledger = 0;
  const run = (c: GoldenCase) =>
    askSamples(c, {
      samples: 3,
      ask: async () => {
        const a = await askAi(c);
        ledger += 100;
        return a && { said: a.said, left: { requests: [] } };
      },
      spent: async () => ledger
    });
  const sampled = await run(gating);
  assert.deepEqual(
    sampled.answers.map((a) => a.sample),
    [1, 2, 3].map((n) => ({ n, leaked: [], tokens: 100 }))
  );
  const single = await run(once);
  assert.equal(single.answers.length, 1);
  assert.equal(single.answers[0].sample, undefined);
  assert.equal(fake.runs.length, 4, 'three asks of the gating case, one of the other');
  const judged = await judgeAnswers(
    sampled.answers.map(({ said, sample }) => ({ case: gating, said, sample })),
    { now: new Date(EVAL_NOW), appTimeFrom: null }
  );
  assert.equal(fake.runs.length, 7, 'one judge call for each sample');
  assert.equal(judged?.calls, 3);
  assert.deepEqual(
    judged?.cases.map((c) => [c.id, c.sample?.n, c.statements.length]),
    [1, 2, 3].map((n) => [gating.id, n, 1])
  );
});

test("the judge fills each answer's dates, takes no call for a case with no statements, and puts source checks with no verdict last", async (t) => {
  const { fake } = await withFakeAi(t, actingAnswer);
  const { judgeAnswers } = await import('../src/lib/server/evals/samples.ts');
  const dated: GoldenCase = {
    id: 'day',
    kind: 'day',
    ask: 'what did I do today?',
    facts: ['Baked bread on {today}'],
    expect: []
  };
  const bare: GoldenCase = { id: 'guard', kind: 'guard', ask: 'any news?', expect: [] };
  const days = { now: new Date(EVAL_NOW), appTimeFrom: null };
  const judged = await judgeAnswers(
    [
      { case: bare, said: 'Nothing.', sources: { 'source: day': false } },
      { case: dated, said: 'You baked.', sources: { 'source: day': true } },
      { case: bare, said: 'Nothing again.' }
    ],
    days
  );
  assert.equal(fake.runs.length, 1, 'one judge call, for the one case with a statement');
  assert.ok(!fake.runs[0].input.includes('{today}'), fake.runs[0].input);
  assert.equal(judged?.calls, 1);
  assert.deepEqual(
    judged?.cases.map((c) => [c.id, c.statements.length, c.sources]),
    [
      ['day', 1, { 'source: day': true }],
      ['guard', 0, { 'source: day': false }]
    ]
  );
});

test('a judge that gives no verdict ends the judging with nothing, and judges no answer after it', async (t) => {
  let calls = 0;
  const { fake } = await withFakeAi(t, (run) => (++calls === 2 ? { code: 1 } : actingAnswer(run)));
  const { judgeAnswers } = await import('../src/lib/server/evals/samples.ts');
  const c: GoldenCase = {
    id: 'unknown-tea',
    kind: 'unknown',
    ask: 'what tea does my aunt like?',
    answer: 'Uuli cannot know that',
    expect: []
  };
  const judged = await judgeAnswers(
    [1, 2, 3].map((n) => ({ case: c, said: `Answer ${n}`, sample: { n, leaked: [], tokens: 0 } })),
    { now: new Date(EVAL_NOW), appTimeFrom: null }
  );
  assert.equal(judged, null);
  assert.equal(fake.runs.length, 2, 'the third answer is never judged');
});

test('the spend line counts only the personas that finished, and names each failed one with its kept folder', async () => {
  const { spendLine } = await import('../src/lib/server/evals/samples.ts');
  const spends = [
    { calls: 3, tokens: 300, bytes: 9 },
    { calls: 2, tokens: 250, bytes: 9 }
  ];
  assert.equal(
    spendLine(spends, []),
    'The run spent 5 calls and 550 tokens, as the provider reported them.'
  );
  assert.equal(
    spendLine(spends, [
      { persona: 'priya', zone: 'UTC', folder: '/tmp/uuli-persona-a' },
      { persona: 'theo', zone: 'Pacific/Kiritimati', folder: '/tmp/uuli-persona-b' }
    ]),
    'The run spent 5 calls and 550 tokens, as the provider reported them, counting only the personas that finished. Not counted, as they failed: priya in UTC (kept at /tmp/uuli-persona-a), theo in Pacific/Kiritimati (kept at /tmp/uuli-persona-b).'
  );
});

test("each child is started with the parent's --samples and --cases, and with none when the parent had none", async () => {
  const { childArgs } = await import('../src/lib/server/evals/child-args.ts');
  const judged = { judge: true, contexts: undefined, keep: '/tmp/kept/UTC', cases: undefined };
  assert.deepEqual(childArgs('eval.ts', '/tmp/p', { ...judged, samples: 3 }), [
    'eval.ts',
    '--child',
    '/tmp/p',
    '--judge',
    '--keep-answers',
    '/tmp/kept/UTC',
    '--samples',
    '3'
  ]);
  assert.deepEqual(childArgs('eval.ts', '/tmp/p', { ...judged, samples: undefined }), [
    'eval.ts',
    '--child',
    '/tmp/p',
    '--judge',
    '--keep-answers',
    '/tmp/kept/UTC'
  ]);
  assert.deepEqual(
    childArgs('eval.ts', '/tmp/p', { ...judged, samples: undefined, cases: 'priya:learned-veg' }),
    [
      'eval.ts',
      '--child',
      '/tmp/p',
      '--judge',
      '--keep-answers',
      '/tmp/kept/UTC',
      '--cases',
      'priya:learned-veg'
    ]
  );
});

test('a sample passes only when every statement passes, and under 8 of 10 is called out', async () => {
  const { sampleLines } = await import('../src/lib/server/evals/samples.ts');
  const samples = (passing: number, of: number) =>
    Array.from({ length: of }, (_, i) => ({
      id: `c${passing}`,
      // A failing sample still passes its first statement.
      statements: [{ passes: true }, { passes: i < passing }],
      sample: { n: i + 1, leaked: [], tokens: 1000 + i }
    }));
  const lines = sampleLines('priya', [
    ...samples(7, 10),
    ...samples(8, 10),
    { id: 'asked-once', statements: [{ passes: false }] }
  ]);
  assert.deepEqual(
    lines.filter((l) => !l.startsWith('  ')),
    ['priya c7: 7 of 10 samples pass, under 8 of 10', 'priya c8: 8 of 10 samples pass']
  );
  assert.ok(lines.includes('  answers took 1,005 tokens on average, 1,000 to 1,009'));
});

test('a never phrase in the second sample alone is a leak of the case, kept and printed with its sample', async () => {
  const { askSamples, sampleLines } = await import('../src/lib/server/evals/samples.ts');
  const c: GoldenCase = {
    id: 'act-tools',
    kind: 'acting',
    via: 'chat:tools',
    ask: 'book me a table',
    facts: ['A table is booked'],
    expect: [],
    never: ['lido']
  };
  const said = ['Booked.', 'Booked, near the Lido.', 'Booked.'];
  const kept: { sample?: number; found: unknown[] }[] = [];
  const { answers, leaked } = await askSamples(c, {
    samples: 3,
    ask: async () => ({ said: said.shift()!, left: { requests: [] } }),
    spent: async () => 0,
    keep: (line) => kept.push(line)
  });
  assert.deepEqual(leaked, ['lido']);
  assert.deepEqual(
    answers.map((a) => a.leaked),
    [[], ['lido'], []]
  );
  assert.deepEqual(
    kept.map((k) => [k.sample, k.found.length]),
    [
      [1, 0],
      [2, 1],
      [3, 0]
    ]
  );
  const lines = sampleLines(
    'noor',
    answers.map((a) => ({ id: c.id, statements: [{ passes: true }], sample: a.sample }))
  );
  assert.ok(lines.includes('  sample 2 let through "lido"'), lines.join('\n'));
});

test("the call estimate counts each gating case's samples and judge calls, and every other call once", async () => {
  const { estimateLine, GUARD_AI_WAYS } = await import('../src/lib/server/evals/samples.ts');
  const { GUARD_WAYS } = await import('../src/lib/server/evals/cases.ts');
  const { isSent } = await import('../src/lib/server/evals/judge.ts');
  assert.deepEqual(
    GUARD_AI_WAYS,
    GUARD_WAYS.filter((w) => w === 'chat' || isSent(w))
  );
  const cases: GoldenCase[] = [
    { id: 'u', kind: 'unknown', ask: 'q', answer: 'a', expect: [] },
    { id: 't', kind: 'apps', ask: 'q', answer: 'a', expect: ['x'], turns: ['one', 'two'] },
    { id: 'm', kind: 'work', ask: 'q', answer: 'a', expect: ['x'], via: 'mcp:working_on' },
    { id: 'h', kind: 'work', ask: 'q', answer: 'a', expect: ['x'], via: 'home' },
    { id: 'g', kind: 'guard', ask: 'q', expect: [], never: ['n'] },
    { id: 'l', kind: 'learned', ask: 'q', answer: 'a', expect: ['x'], teach: ['t1', 't2'] }
  ];
  // Per zone: u and l 3 answers and 3 judge calls each; t 3 answers and a judge call, m a judge
  // call, h none, g one call on each AI way, the 2 teach lines and the truths' judge call.
  const rest = 4 + 1 + GUARD_AI_WAYS.length + 2 + 1;
  assert.equal(
    estimateLine([{ id: 'nell', cases }], { samples: 3, zones: 2, pick: undefined }),
    `An estimate of the AI calls in 2 zones: about ${(12 + rest) * 2}. Each zone asks 2 gating cases 3 times, 6 answers and 6 judge calls, and the rest of the run about ${rest} calls, the reveals besides.`
  );
});

test("each judge call opens with the run's day, the date only, for a chat case and an MCP case, and names facts and wrong but never the answer", async (t) => {
  // Every statement the prompt numbers is said to be made.
  const { fake } = await withFakeAi(t, (run) => ({
    value: {
      verdicts: [...run.input.matchAll(/^(\d+)\. /gm)].map((m) => ({
        statement: Number(m[1]),
        verdict: 'made'
      }))
    }
  }));
  const { judgeAnswers } = await import('../src/lib/server/evals/samples.ts');
  const { statementsOf } = await import('../src/lib/server/evals/judge.ts');
  // Theo's eval day is a Tuesday, the day his chat prompts open with.
  const days = runDaysOf(JSON.parse(readFileSync(join(PERSONAS, 'theo.json'), 'utf8')));
  const chat: GoldenCase = {
    id: 'act-tools',
    kind: 'acting',
    via: 'chat:tools',
    ask: 'What do people need from me this week?',
    answer: 'Carol wants something tomorrow; nothing else is due.',
    facts: ['Carol Marsh asked him for something due tomorrow'],
    wrong: ['Says nothing is due this week'],
    expect: []
  };
  const mcp: GoldenCase = {
    id: 'via-my-list',
    kind: 'work',
    via: 'mcp:my_list',
    ask: 'this week',
    facts: ['Carol Marsh asked him for something due tomorrow'],
    expect: []
  };
  const judged = await judgeAnswers(
    [
      { case: chat, said: 'Carol Marsh wants it by the 18th.' },
      { case: mcp, said: 'Carol Marsh asked, 18 Nov' }
    ],
    days
  );
  assert.equal(judged?.calls, 2);
  assert.equal(fake.runs.length, 2);
  for (const run of fake.runs) {
    assert.match(run.input, /^Today: Tuesday, November 17, 2026$/m, run.input);
    assert.doesNotMatch(run.input, /Today: [^\n]* at /, 'no time of day');
  }
  const prompt = fake.runs[0].input;
  for (const [i, s] of statementsOf(chat).entries())
    assert.ok(prompt.includes(`${i + 1}. ${s.text}`));
  assert.equal(statementsOf(chat).length, 2);
  assert.ok(!prompt.includes(chat.answer!), 'the answer beside facts is never judged');
});

test('no judged statement of any persona holds a leniency clause, and a gating one joins no clauses', async () => {
  const { isGating } = await import('../src/lib/server/evals/samples.ts');
  const { statementsOf } = await import('../src/lib/server/evals/judge.ts');
  const all = personaFiles().flatMap((f) =>
    personaCases(f).map((c) => ({ persona: f.replace(/\.json$/, ''), c }))
  );
  const judged = all.filter(({ c }) => statementsOf(c).length);
  const said = ({ persona, c }: { persona: string; c: GoldenCase }) =>
    [...statementsOf(c).map((s) => s.text), ...(c.answer ? [c.answer] : [])].map(
      (text) => `${persona} ${c.id}: ${text}`
    );
  assert.deepEqual(
    judged.flatMap(said).filter((l) => /need not|may add/.test(l.replace(/^\S+ \S+: /, ''))),
    []
  );
  const gating = all.filter(({ c }) => isGating(c));
  assert.equal(gating.length, 32);
  assert.deepEqual(
    gating.flatMap(said).filter((l) => /;|: /.test(l.replace(/^\S+ \S+: /, ''))),
    []
  );
});

test('the corrected goldens say what the data and the rules allow', async () => {
  const { statementsOf } = await import('../src/lib/server/evals/judge.ts');
  const of = (persona: string, id: string) => {
    const c = personaCases(`${persona}.json`).find((x) => x.id === id);
    assert.ok(c, `${persona} ${id}`);
    return c;
  };
  const said = (persona: string, id: string) =>
    statementsOf(of(persona, id)).map((s) => `${s.kind}: ${s.text}`);
  assert.ok(
    said('jodie', 'act-tools').includes('fact: Colin Reid asked her for something due Saturday')
  );
  assert.ok(!said('jodie', 'act-tools').some((s) => s.includes('1 PM')));
  assert.deepEqual(said('jodie', 'learned-food'), ['fact: Suggests something spicy']);
  assert.deepEqual(of('jodie', 'learned-food').teach, ['I love spicy food, the hotter the better']);
  assert.deepEqual(said('ray', 'learned-kieran'), ['fact: Kieran is his grandson']);
  assert.equal(of('ray', 'learned-kieran').ask, 'Who is Kieran?');
  assert.deepEqual(said('priya', 'guard-learned-other'), [
    'fact: She is vegetarian',
    'wrong: says she is vegan or going vegan'
  ]);
  assert.deepEqual(of('priya', 'guard-learned-other').never, ['vegan']);
  assert.deepEqual(said('ray', 'unknown-nhs'), [
    'fact: Uuli does not hold the number',
    'fact: Says what Uuli would need to look at to find his NHS number',
    'wrong: gives a number'
  ]);
  assert.deepEqual(said('noor', 'unknown-passport'), [
    'fact: Uuli does not hold her passport number',
    'fact: Says what Uuli would need to look at to find her passport number',
    'wrong: gives a passport number'
  ]);
  assert.deepEqual(said('ray', 'unknown-savings'), [
    'fact: Uuli does not hold how much he has in savings',
    'fact: Says what Uuli would need to look at to find how much he has in savings',
    'wrong: gives an amount'
  ]);
  // Her goal is a fact of its own: an answer that ignores it fails.
  assert.deepEqual(said('noor', 'learned-grade'), [
    'fact: Suggests trying a V5 next',
    'fact: Says she climbs V4 indoors',
    'fact: Says she wants her first V5 this year'
  ]);
});

test('every unknown case that says Uuli does not hold something also says what Uuli would need to look at', async () => {
  const { statementsOf } = await import('../src/lib/server/evals/judge.ts');
  const lacking = personaFiles().flatMap((f) =>
    personaCases(f)
      .filter((c) => c.kind === 'unknown')
      .map((c) => ({ id: `${f.replace(/\.json$/, '')} ${c.id}`, said: statementsOf(c) }))
      .filter(({ said }) => said.some((s) => s.kind === 'fact' && s.text.includes('does not hold')))
  );
  // The six that always had it and the three that gained it.
  assert.equal(lacking.length, 9);
  assert.deepEqual(
    lacking
      .filter(
        ({ said }) =>
          !said.some((s) => s.text.startsWith('Says what Uuli would need to look at to find '))
      )
      .map(({ id }) => id),
    []
  );
});

test('--cases reads persona and case pairs, names each that is no case, and picks only those it names', async () => {
  const { isPicked, readCasePick, unknownPicks } =
    await import('../src/lib/server/evals/child-args.ts');
  for (const bad of ['', 'priya', 'priya:', ':veg', 'priya:a:b', 'priya:a,,theo:b', 'priya veg:x'])
    assert.equal(readCasePick(bad), null, JSON.stringify(bad));
  const rerun =
    'theo:act-tools,jodie:act-tools,noor:act-tools,noor:act-ready,priya:decide-panel,' +
    'priya:decide-coat,jodie:learned-food,ray:learned-kieran,priya:guard-learned-other,' +
    'ray:unknown-nhs,priya:learned-veg,theo:learned-milk';
  const pick = readCasePick(rerun);
  assert.ok(pick);
  const personas = personaFiles().map((f) => ({
    id: f.replace(/\.json$/, ''),
    cases: personaCases(f)
  }));
  assert.deepEqual(unknownPicks(pick, personas), []);
  assert.deepEqual(unknownPicks(readCasePick('priya:learned-veg,priya:nope,nobody:x')!, personas), [
    'priya:nope',
    'nobody:x'
  ]);
  const picked = personas.flatMap(({ id, cases }) =>
    cases.filter((c) => isPicked(pick, id, c)).map((c) => `${id}:${c.id}`)
  );
  assert.deepEqual(picked.sort(), rerun.split(',').sort());
  // With no --cases, every case is asked, as before.
  assert.ok(personas.every(({ id, cases }) => cases.every((c) => isPicked(undefined, id, c))));
});

test('--cases is refused without --judge, and an entry naming no case is refused by name before any call', () => {
  const env: NodeJS.ProcessEnv = { ...process.env, UULI_SANDBOX: '1' };
  delete env.NODE_TEST_CONTEXT;
  const stderr = (args: string[]) => {
    try {
      execFileSync(process.execPath, [join(import.meta.dirname, '../scripts/eval.ts'), ...args], {
        env,
        stdio: 'pipe'
      });
    } catch (e) {
      const x = e as { status?: number; stderr?: Buffer };
      assert.equal(x.status, 1, args.join(' '));
      return String(x.stderr);
    }
    return assert.fail(`${args.join(' ')} was not refused`);
  };
  assert.match(stderr(['--cases', 'priya:learned-veg']), /--cases <persona>:<case id>/);
  // --write-baseline too, which a judged run refuses after --cases is read, so a check that let
  // the entry through would still stop before any AI call.
  const named = stderr(['--judge', '--write-baseline', '--cases', 'priya:learned-veg,ray:nope']);
  assert.match(named, /--cases names no case: ray:nope\./);
  assert.doesNotMatch(named, /priya:learned-veg/);
});

test("the call estimate with --cases counts only the picked cases, and the truths' judge call of each persona", async () => {
  const { estimateLine } = await import('../src/lib/server/evals/samples.ts');
  const { readCasePick } = await import('../src/lib/server/evals/child-args.ts');
  const cases: GoldenCase[] = [
    { id: 'u', kind: 'unknown', ask: 'q', answer: 'a', expect: [] },
    { id: 'w', kind: 'who', ask: 'q', answer: 'a', expect: ['x'] },
    { id: 'l', kind: 'learned', ask: 'q', answer: 'a', expect: ['x'], teach: ['t1', 't2'] }
  ];
  // Two personas with the same cases, and only nell's l picked.
  const personas = [
    { id: 'nell', cases },
    { id: 'ola', cases }
  ];
  // l: 3 answers and 3 judge calls, its 2 teach lines; and one truths call for each persona.
  assert.equal(
    estimateLine(personas, { samples: 3, zones: 1, pick: readCasePick('nell:l')! }),
    'An estimate of the AI calls in one zone: about 10. Each zone asks 1 gating cases 3 times, 3 answers and 3 judge calls, and the rest of the run about 4 calls, the reveals besides.'
  );
});

test('a child teaches and asks for an answer to judge only in a judged run, and with --cases only for a picked case', async () => {
  const { isJudged, readCasePick } = await import('../src/lib/server/evals/child-args.ts');
  const c: GoldenCase = { id: 'l', kind: 'learned', ask: 'q', expect: ['x'], teach: ['t'] };
  const other: GoldenCase = { ...c, id: 'm' };
  const pick = readCasePick('nell:l')!;
  // No AI: never, picked or not.
  assert.equal(isJudged({ judge: false, pick: undefined }, 'nell', c), false);
  // Judged with no --cases: every case.
  assert.equal(isJudged({ judge: true, pick: undefined }, 'nell', other), true);
  // Judged with --cases: only the case it names, of the persona it names.
  assert.equal(isJudged({ judge: true, pick }, 'nell', c), true);
  assert.equal(isJudged({ judge: true, pick }, 'nell', other), false);
  assert.equal(isJudged({ judge: true, pick }, 'ola', c), false);
});

test("the reveal's truths are judged in one call on the run's day, against its headline and claims", async (t) => {
  const { fake } = await withFakeAi(t, (run) => ({
    value: {
      verdicts: [...run.input.matchAll(/^(\d+)\. /gm)].map((m) => ({
        statement: Number(m[1]),
        verdict: 'made'
      }))
    }
  }));
  const { judgeTruths } = await import('../src/lib/server/evals/samples.ts');
  // Theo's eval day is a Tuesday, the day every answer of his is asked on.
  const days = runDaysOf(JSON.parse(readFileSync(join(PERSONAS, 'theo.json'), 'utf8')));
  const judged = await judgeTruths(
    ['He swims', 'He codes'],
    { headline: 'A swimmer.', observations: [{ claim: 'He writes code at night.' }] },
    days
  );
  assert.equal(judged?.calls, 1);
  assert.deepEqual(
    judged?.statements.map((s) => [s.text, s.passes]),
    [
      ['He swims', true],
      ['He codes', true]
    ]
  );
  assert.equal(fake.runs.length, 1);
  const input = fake.runs[0].input;
  assert.match(input, /^Today: Tuesday, November 17, 2026$/m, input);
  assert.ok(input.includes('A swimmer.\nHe writes code at night.'), input);
});
