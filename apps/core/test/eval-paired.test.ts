import assert from 'node:assert/strict';
import fs, {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { after, beforeEach, mock, test } from 'node:test';
import { dateWords } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';

// A login shell that only prints a PATH, set before anything is imported: no case may read the
// developer's own settings.
const root = useThrowawayHome('eval-paired');
writeFileSync(join(root, 'shell'), '#!/bin/sh\necho /usr/bin\n');
chmodSync(join(root, 'shell'), 0o755);
process.env.SHELL = join(root, 'shell');

const { memory } = await import('@uuli/memory');
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
const { EVAL_ACCESS, JUDGED_SETUP, otherSetup, readStatementVerdicts, requireSafeMode } =
  await import('../src/lib/server/evals/judge.ts');
const {
  PAIRED_K,
  PAIRED_MAX_FACTS,
  PAIRED_SAMPLES,
  chanceAhead,
  detectionRate,
  falseWorseRate,
  pairedK,
  pairedRead
} = await import('../src/lib/server/evals/paired.ts');
const { AT_ONCE, pairedRun, partialLine, rejudge, spendLine, spendOf, verdict } =
  await import('../scripts/eval-paired.ts');
const { fillPlaceholders, nextBaseline, readBaseline, readBaselineFile, runDaysOf } =
  await import('../src/lib/server/evals/score.ts');
const { readCases } = await import('../src/lib/server/evals/golden.ts');
const { fakeCli } = await import('./fake-cli.ts');
const { oneOfEachKind } = await import('./golden-fixture.ts');
type CliRun = import('../src/lib/server/ai/run.ts').CliRun;
type EgressEntry = import('@uuli/contract').EgressEntry;
type PairedInput = import('../scripts/eval-paired.ts').PairedInput;
type KnownWorse = import('../src/lib/server/evals/score.ts').KnownWorse;

const mem = await memory();

const HELP = { stdout: 'Options:\n  --safe-mode  Leave out your own setup\n' };
const { todayLine } = await import('../src/lib/server/today.ts');
const TODAY = todayLine(new Date(2026, 10, 25, 4, 30));
/** The Today line a minute later on the same day, and the same time the next day. */
const LATER = todayLine(new Date(2026, 10, 25, 4, 31));
const NEXT_DAY = todayLine(new Date(2026, 10, 26, 4, 30));

/** The fake CLI: its help lists --safe-mode, an answer echoes its prompt, and the judge says
 * made when the answer holds `madeWhen`. */
function install(madeWhen = 'never in a prompt') {
  const fake = fakeCli(
    (run: CliRun) => {
      if (run.args.includes('--help')) return HELP;
      if (run.args.includes('--json-schema')) {
        const verdict = run.input.includes(madeWhen) ? 'made' : 'not made';
        return { value: { verdicts: [{ statement: 1, verdict }] } };
      }
      return { text: `You asked: ${run.input}` };
    },
    { answersProbes: true }
  );
  useCliRunner(fake.runner);
  return { runs: fake.runs, calls: () => fake.runs.filter((r) => !r.args.includes('--help')) };
}

let n = 0;
/**
 * A persona file and two context dirs, each case's context given per side. With `cases`, that many
 * cases `q1`, `q2`... run in that order in place of who, each marked `(q<n>)` in its question and
 * prompt so a fake CLI can tell them apart.
 */
function fixture(opts: {
  answer?: string;
  before: string;
  after: string;
  cases?: number;
}): PairedInput {
  const dir = join(root, `run-${++n}`);
  // A whole golden list, so the persona file passes readGolden; only the saved cases are judged.
  const who = {
    ...oneOfEachKind().find((c) => c.id === 'who')!,
    ask: 'Where does Nell work?',
    expect: ['bakery'],
    answer: opts.answer ?? 'Nell works at the bakery.'
  };
  const ids = opts.cases ? Array.from({ length: opts.cases }, (_, i) => `q${i + 1}`) : ['who'];
  const golden = [
    ...oneOfEachKind().map((c) => (c.id === 'who' ? who : c)),
    ...ids
      .filter((id) => id !== 'who')
      .map((id) => ({ ...who, id, ask: `Where does Nell work (${id})?` }))
  ];
  mkdirSync(join(dir, 'personas'), { recursive: true });
  writeFileSync(join(dir, 'personas', 'nell.json'), JSON.stringify({ id: 'nell', golden }));
  writeFileSync(join(dir, 'guards.json'), '[]');
  for (const side of ['before', 'after'] as const) {
    mkdirSync(join(dir, side, 'nell'), { recursive: true });
    for (const id of ids)
      writeFileSync(
        join(dir, side, 'nell', `${id}.json`),
        JSON.stringify({
          system: 'You are Uuli.',
          prompt: id === 'who' ? opts[side] : `${opts[side]} (${id})`
        })
      );
  }
  return {
    before: join(dir, 'before'),
    after: join(dir, 'after'),
    personas: join(dir, 'personas'),
    read: async () => ['--safe-mode'],
    cliVersion: async () => '1.0.0 (fake)'
  };
}

const safe = async () => ['--safe-mode'];
const none = async () => [];

beforeEach(async () => {
  useCliRunner(null);
  await mem.setSetting('access', { aiReadsText: true, sources: {}, folders: [] });
});

test('rejudge refuses a differing setup, and both need safe mode first', async () => {
  const { runs } = install();
  const same = { before: `${TODAY}\nWhere?`, after: `${TODAY}\nWhere?` };

  // With no --safe-mode on offer, the run sets the eval's access and stops.
  await assert.rejects(
    pairedRun({ ...fixture(same), read: none }),
    /cannot leave the user's setup out/
  );
  assert.deepEqual(await mem.getSetting('access'), {
    sources: {},
    folders: [],
    ...EVAL_ACCESS
  });

  // A finished run's answers file, then rejudged: refused without safe mode, and refused when
  // its setup differs in one field, naming it.
  const done = await pairedRun(fixture(same));
  await assert.rejects(rejudge(done.file, none), /cannot leave the user's setup out/);
  const stored = JSON.parse(readFileSync(done.file, 'utf8'));
  writeFileSync(done.file, JSON.stringify({ ...stored, setup: { ...stored.setup, rubric: 3 } }));
  await assert.rejects(rejudge(done.file, safe), /rubric is 3 there and 4 here/);

  assert.equal(runs.length, 0, 'no call and no read of the CLI');
});

test('a judge model bump needs no new baseline: the paired run judges both sides itself', async () => {
  install();
  const same = { before: `${TODAY}\nWhere?`, after: `${TODAY}\nWhere?` };
  // The setup after a bump; the tracked baseline still records the model it was written with.
  const was = JUDGED_SETUP.judgeModel;
  JUDGED_SETUP.judgeModel = 'claude-next';
  try {
    const done = await pairedRun(fixture(same));
    assert.equal(JSON.parse(readFileSync(done.file, 'utf8')).setup.judgeModel, 'claude-next');
  } finally {
    JUDGED_SETUP.judgeModel = was;
  }
});

test('contexts that differ only in the Today time read as same without a call', async () => {
  const { calls } = install('Thursday, November 26');
  const later = LATER;
  const sameRun = await pairedRun({
    ...fixture({ before: `${TODAY}\nWhere?`, after: `${later}\nWhere?` }),
    read: undefined
  });
  assert.deepEqual(
    sameRun.reads.map((r) => [r.read, r.before, r.after]),
    [['same', null, null]]
  );
  assert.equal(calls().length, 0);

  // Another day is a real difference: each side is asked and each answer judged.
  const nextDay = NEXT_DAY;
  const { reads, file } = await pairedRun({
    ...fixture({ before: `${TODAY}\nWhere?`, after: `${nextDay}\nWhere?` }),
    read: undefined
  });
  const answers = calls().filter((r) => !r.args.includes('--json-schema'));
  assert.equal(answers.length, 2 * PAIRED_SAMPLES);
  assert.equal(calls().length, 4 * PAIRED_SAMPLES, 'one judgement per answer');
  for (const r of answers) {
    assert.ok(r.args.includes('--safe-mode'), 'the user setup is left out');
    assert.equal(r.args[r.args.indexOf('--model') + 1], EVAL_ACCESS.agent.model);
    assert.ok(r.input.includes(TODAY) || r.input.includes(nextDay), 'sent unmasked');
  }
  assert.deepEqual(
    reads.map((r) => [r.read, r.before, r.after]),
    [['better', 0, PAIRED_SAMPLES]]
  );
  const stored = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(stored.setup, JUDGED_SETUP);
  assert.equal(stored.cli, '1.0.0 (fake)');
});

test("the answers file keeps the run's own calls and tokens, split into answering and judging", async () => {
  // Rows from earlier runs in this memory must not count.
  install('Thursday, November 26');
  const nextDay = NEXT_DAY;
  await pairedRun(fixture({ before: `${TODAY}\nWhere?`, after: `${nextDay}\nWhere?` }));

  const fake = fakeCli(
    (run: CliRun) => {
      if (run.args.includes('--help')) return HELP;
      if (run.args.includes('--json-schema'))
        return {
          value: { verdicts: [{ statement: 1, verdict: 'made' }] },
          usage: { input_tokens: 7, output_tokens: 3 }
        };
      return { text: 'Nell works at the bakery.', usage: { input_tokens: 100, output_tokens: 20 } };
    },
    { answersProbes: true }
  );
  useCliRunner(fake.runner);
  const { file } = await pairedRun(
    fixture({ before: `${TODAY}\nWhere?`, after: `${nextDay}\nWhere?` })
  );
  const answers = 2 * PAIRED_SAMPLES;
  const want = {
    calls: 2 * answers,
    answered: 2 * answers,
    tokens: { answering: 120 * answers, judging: 10 * answers }
  };
  const { spend } = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(spend, want);
  assert.equal(
    spendLine(spend),
    `Spent: ${2 * answers} calls, ${2 * answers} answered, ${120 * answers} tokens answering and ${10 * answers} judging.`
  );
});

test('rejudge counts how often the judge gives its stored verdicts again', async () => {
  install('Thursday, November 26');
  const nextDay = NEXT_DAY;
  const { file } = await pairedRun(
    fixture({ before: `${TODAY}\nWhere?`, after: `${nextDay}\nWhere?` })
  );
  // The judge now says made for every answer: the before side's ten verdicts change.
  install('You asked');
  const a = await rejudge(file, safe);
  const of = 2 * PAIRED_SAMPLES;
  assert.deepEqual(a.statements, { agree: PAIRED_SAMPLES, of });
  assert.deepEqual(a.answers, { agree: PAIRED_SAMPLES, of });
  assert.deepEqual(
    a.each.map((e) => [e.id, e.agree, e.of]),
    [['who', PAIRED_SAMPLES, of]]
  );
});

test("rejudge judges each answer against its own side's stored day, and refuses a file without them", async () => {
  install('Thursday, November 26');
  const { file } = await pairedRun(
    fixture({ before: `${TODAY}\nWhere?`, after: `${NEXT_DAY}\nWhere?` })
  );
  const stored = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(stored.cases[0].today, {
    before: 'Wednesday, November 25, 2026',
    after: 'Thursday, November 26, 2026'
  });
  // The stored days, not ones read again: each side's is changed by hand first.
  const days = { before: 'Monday, January 5, 2026', after: 'Friday, January 9, 2026' };
  writeFileSync(file, JSON.stringify({ ...stored, cases: [{ ...stored.cases[0], today: days }] }));
  const { calls } = install('You asked');
  await rejudge(file, safe);
  // Judged at once, so the calls come in any order: each answer names the day it was asked on.
  const judged = calls().map((r) => [
    /^Today: (.*)$/m.exec(r.input)?.[1],
    r.input.includes(NEXT_DAY) ? days.after : days.before
  ]);
  assert.equal(judged.length, 2 * PAIRED_SAMPLES);
  for (const [day, side] of judged) assert.equal(day, side);
  assert.equal(judged.filter(([, side]) => side === days.after).length, PAIRED_SAMPLES);
  for (const today of [undefined, { before: days.before }, { ...days, after: 'Friday' }]) {
    writeFileSync(file, JSON.stringify({ ...stored, cases: [{ ...stored.cases[0], today }] }));
    await assert.rejects(
      rejudge(file, safe),
      /Case 1 of the answers file has no day for each side's Today line/,
      JSON.stringify(today)
    );
  }
});

test('a saved context with no Today line stops the run before any call', async () => {
  const { calls } = install();
  await assert.rejects(
    pairedRun(fixture({ before: 'Where?', after: `${TODAY}\nWhere?` })),
    /nell\/who: its before context has no Today line/
  );
  await assert.rejects(
    pairedRun(fixture({ before: `${TODAY}\nWhere?`, after: 'Where?' })),
    /nell\/who: its after context has no Today line/
  );
  assert.deepEqual(calls(), []);
});

test("the default fill gives a statement the persona's days, as the eval run had them", async () => {
  install();
  const input = fixture({
    answer: 'Nell has kept the bakery books {since}, and {today} too.',
    before: `${TODAY}\nWhere?`,
    after: `${TODAY}\nWhere?`
  });
  const file = join(input.personas!, 'nell.json');
  const nell = JSON.parse(readFileSync(file, 'utf8'));
  // A Tuesday on the eval clock (2026-11-17), with app time from 30 days before at 07:45.
  writeFileSync(
    file,
    JSON.stringify({ ...nell, weekday: 2, appTime: { days: 30, pattern: [['07:45', 20, 'Mail']] } })
  );
  const stored = JSON.parse(readFileSync((await pairedRun(input)).file, 'utf8'));
  // {since} is the first app-time day as the app-time heading writes a day: the one date style.
  const since = dateWords({ day: '2026-10-18' }, new Date(2026, 10, 17)).toLowerCase();
  assert.deepEqual(stored.cases[0].statements, [
    {
      text: `Nell has kept the bakery books ${since}, and tuesday, november 17, 2026 too.`,
      kind: 'fact'
    }
  ]);
});

test('an injected fill gives the statements the judge sees and the answers file keeps', async () => {
  install();
  const { file } = await pairedRun({
    ...fixture({
      answer: 'Nell has worked at the bakery {since}.',
      before: `${TODAY}\nWhere?`,
      after: `${TODAY}\nWhere?`
    }),
    fill: (text) => text.replace('{since}', 'since March 2024')
  });
  const stored = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(stored.cases[0].statements, [
    { text: 'Nell has worked at the bakery since March 2024.', kind: 'fact' }
  ]);
});

test('a recorded setup is compared field by field, naming each that differs', () => {
  assert.equal(otherSetup({ ...JUDGED_SETUP }), null);
  const why = otherSetup({ ...JUDGED_SETUP, answerModel: 'claude-other' });
  assert.match(why!, /^answerModel is "claude-other" there/);
  assert.doesNotMatch(why!, /judgeModel|rubric|ownSetup/);
  assert.match(otherSetup({ ...JUDGED_SETUP, extra: 1 })!, /^extra is 1 there and nothing here$/);
  assert.equal(otherSetup(undefined), 'it has no setup record');
});

test('safe mode is required before any call: no other flags will do', async () => {
  const { runs } = install();
  for (const flags of [[], null, ['--safe-mode', '--more']])
    await assert.rejects(
      requireSafeMode(async () => flags),
      /cannot leave the user's setup out/
    );
  await requireSafeMode(safe);
  assert.equal(runs.length, 0);
});

test("the paired rule's rates meet the bar at every statement count it allows", () => {
  // The arithmetic itself, against the reference script's printed values for n 10 and k 8.
  assert.equal(chanceAhead(10, 8, { pBefore: 0.05, pAfter: 0.95 }).toFixed(3), '0.925');
  const counts = [9, 30, PAIRED_MAX_FACTS];
  const rates = counts.map((m) => [m, falseWorseRate(m)] as const);
  for (const [m, rate] of rates)
    console.log(
      `n ${PAIRED_SAMPLES}, k ${PAIRED_K}: false worse over ${m} statements ${(100 * rate).toFixed(1)}%`
    );
  console.log(`detection from 0.05 to 0.95: ${(100 * detectionRate()).toFixed(1)}%`);
  for (const [m, rate] of rates) assert.ok(rate < 0.05, `false worse over ${m}: ${rate}`);
  assert.ok(detectionRate() >= 0.8);
});

test('the paired rule reads worse or better only at a lead of PAIRED_K, and its rate is the one quoted', () => {
  assert.equal(pairedRead({ before: PAIRED_K, after: 0 }), 'worse');
  assert.equal(pairedRead({ before: PAIRED_K - 1, after: 0 }), 'same');
  assert.equal(pairedRead({ before: 0, after: PAIRED_K }), 'better');
  assert.equal(pairedRead({ before: 0, after: PAIRED_K - 1 }), 'same');
  // The reference script's value for the largest run the paired rule allows.
  assert.equal(falseWorseRate(60).toFixed(3), '0.012');
  assert.ok(falseWorseRate(9) < falseWorseRate(30));
  assert.ok(falseWorseRate(30) < falseWorseRate(60));
});

test('PAIRED_K is the smallest lead whose false-worse rate over a full batch stays under 5 percent', () => {
  assert.deepEqual([8, 9, 10].map(pairedK), [7, 7, 8]);
  assert.equal(PAIRED_K, pairedK(PAIRED_SAMPLES));
  // At 8 samples a lead of 7 reads worse, where a fixed lead of 8 never could.
  assert.equal(pairedRead({ before: 8, after: 1 }, pairedK(8)), 'worse');
  for (const samples of [8, 9, 10]) {
    const k = pairedK(samples);
    assert.ok(falseWorseRate(PAIRED_MAX_FACTS, { samples, k }) < 0.05);
    assert.ok(falseWorseRate(PAIRED_MAX_FACTS, { samples, k: k - 1 }) >= 0.05);
  }
});

test('a saved prompt holding a line the secret check matches leaves without it', async () => {
  const { calls } = install();
  const earlier = new Set((await mem.egress({ limit: 1000 })).map((r) => r.id));
  await pairedRun(
    fixture({
      before: changed.before,
      after: `${changed.after}\nMum's wifi password is on the router`
    })
  );
  const answers = calls().filter((r) => !r.args.includes('--json-schema'));
  assert.equal(answers.length, 2 * PAIRED_SAMPLES);
  for (const r of answers) {
    assert.match(r.input, /Where\?/);
    assert.doesNotMatch(r.input, /wifi password/);
  }
  const rows = (await mem.egress({ limit: 1000 })).filter(
    (r) => !earlier.has(r.id) && r.purpose === 'chat'
  );
  assert.deepEqual(
    rows.map((r) => r.withheld).sort((a, b) => a.length - b.length),
    [
      ...Array(PAIRED_SAMPLES).fill([]),
      ...Array(PAIRED_SAMPLES).fill([{ category: 'credentials', count: 1 }])
    ]
  );
});

test('a run of more statements than one batch holds runs in batches, a case never split', async () => {
  // Three cases of 23 statements, 69 in all: the first two fill one batch, the third the next.
  const fake = fakeCli(
    (run: CliRun) => {
      if (run.args.includes('--help')) return HELP;
      if (run.args.includes('--json-schema')) {
        const count = run.input.match(/^\d+\. /gm)?.length ?? 0;
        const verdicts = Array.from({ length: count }, (_, i) => ({
          statement: i + 1,
          verdict: 'made'
        }));
        return { value: { verdicts } };
      }
      return { text: 'Nell works at the bakery.' };
    },
    { answersProbes: true }
  );
  useCliRunner(fake.runner);
  const input = fixture({ ...changed, cases: 3 });
  const file = join(input.personas!, 'nell.json');
  const nell = JSON.parse(readFileSync(file, 'utf8'));
  const facts = (id: string) => Array.from({ length: 23 }, (_, i) => `Fact ${i + 1} of ${id}.`);
  const golden = nell.golden.map((c: { id: string }) =>
    /^q\d$/.test(c.id) ? { ...c, facts: facts(c.id) } : c
  );
  writeFileSync(file, JSON.stringify({ ...nell, golden }));

  const { reads, batches } = await pairedRun(input);
  assert.deepEqual(batches, [['nell/q1', 'nell/q2'], ['nell/q3']]);
  const sizes = [1, 2].map((b) => reads.filter((r) => r.batch === b).length);
  assert.deepEqual(sizes, [46, 23]);
  assert.ok(sizes.every((n) => n <= PAIRED_MAX_FACTS));
  for (const id of ['q1', 'q2', 'q3'])
    assert.equal(new Set(reads.filter((r) => r.id === id).map((r) => r.batch)).size, 1, id);
});

test('a judge reply without exactly one verdict per statement is refused, never scored', () => {
  const made = (statement: unknown) => ({ statement, verdict: 'made' });
  const reply = (...verdicts: unknown[]) => ({ verdicts });
  assert.deepEqual(
    readStatementVerdicts(reply({ statement: 2, verdict: 'not made' }, made(1)), 2),
    ['made', 'not made']
  );
  const refused: [string, unknown][] = [
    ['too short', reply(made(1))],
    ['too long', reply(made(1), made(2), made(3))],
    ['a doubled statement number', reply(made(1), made(1))],
    ['a number out of range', reply(made(1), made(3))],
    ['a non-integer number', reply(made(1), made(1.5))],
    ['an unknown verdict word', reply(made(1), { statement: 2, verdict: 'maybe' })]
  ];
  for (const [what, value] of refused) assert.equal(readStatementVerdicts(value, 2), null, what);
});

test('the spend counts answers and judgements apart, and refuses a purpose the run never asks', () => {
  const row = (purpose: string, tokens: number): EgressEntry => ({
    id: `${purpose}-${tokens}`,
    at: '2026-11-25T09:30:00.000Z',
    purpose,
    to: 'claude',
    profile: null,
    model: null,
    tools: false,
    bytes: 10,
    tokens,
    withheld: [],
    pieces: null,
    ok: true,
    ms: 5,
    toolsUsed: null
  });
  assert.deepEqual(spendOf([row('chat', 30), row('dev-judge', 7), row('chat', 3)]), {
    calls: 3,
    answered: 3,
    tokens: { answering: 33, judging: 7 }
  });
  assert.throws(() => spendOf([row('chat', 30), row('reveal', 9)]), /for reveal/);
});

test('a case saved only after the change is named as skipped, never dropped unseen', async () => {
  install();
  const input = fixture({ before: `${TODAY}\nWhere?`, after: `${TODAY}\nWhere?` });
  writeFileSync(
    join(input.after, 'nell', 'new.json'),
    JSON.stringify({ system: 'You are Uuli.', prompt: 'New?' })
  );
  const log = mock.method(console, 'log', () => {});
  try {
    const done = await pairedRun(input);
    assert.deepEqual(
      done.reads.map((r) => r.id),
      ['who']
    );
  } finally {
    log.mock.restore();
  }
  assert.deepEqual(
    log.mock.calls.map((c) => c.arguments[0]),
    ['nell/new is saved only after the change, so it is skipped.']
  );
});

const changed = {
  before: `${TODAY}\nWhere?`,
  after: `${NEXT_DAY}\nWhere?`
};

/**
 * A fake CLI for a run of the `q` cases whose first answer or judgement for case `at` fails, or
 * with `every`, each of its answers. Each call takes its own time, so the calls already running
 * finish in a mixed order. `judged` counts each case's judgements that gave verdicts.
 */
function failIn(at: string, failing: 'answer' | 'judge', every = false) {
  const judged: Record<string, number> = {};
  let made = 0;
  let failedAt: number | null = null;
  const fake = fakeCli(
    async (run: CliRun) => {
      if (run.args.includes('--help')) return HELP;
      const call = made++;
      const judging = run.args.includes('--json-schema');
      const id = /\((q\d)\)/.exec(run.input)?.[1] ?? '';
      if (id === at && judging === (failing === 'judge') && (every || failedAt === null)) {
        failedAt ??= call;
        return { code: 1 };
      }
      await new Promise((done) => setTimeout(done, [3, 0, 9, 1, 6][call % 5]));
      if (!judging) return { text: `At the bakery. (${id})` };
      judged[id] = (judged[id] ?? 0) + 1;
      return { value: { verdicts: [{ statement: 1, verdict: 'made' }] } };
    },
    { answersProbes: true }
  );
  useCliRunner(fake.runner);
  return { judged, made: () => made, failedAt: () => failedAt, runner: fake.runner };
}

const samplesOf = (c: { before: unknown[]; after: unknown[] }) => c.before.length + c.after.length;

test('a failure in the third of five cases keeps the two before it and its own finished samples', async () => {
  for (const failing of ['answer', 'judge'] as const) {
    const run = failIn('q3', failing);
    const input = fixture({ ...changed, cases: 5 });
    const file = join(input.after, 'paired-answers.json');
    // An answer whose judgement failed was paid for and is not kept.
    const leftOut =
      failing === 'judge' ? '1 paid answer was left out' : '0 paid answers were left out';
    await assert.rejects(pairedRun(input), (e: Error) => {
      assert.match(e.message, /^nell\/q3 stopped the run: /);
      assert.match(
        e.message,
        failing === 'answer' ? /answer \d+ failed \(failed\)/ : /could not be judged/
      );
      assert.ok(e.message.includes(`saved in ${file}, marked partial`), e.message);
      assert.ok(e.message.includes(leftOut), e.message);
      return true;
    });
    const stored = JSON.parse(readFileSync(file, 'utf8'));
    assert.deepEqual(
      stored.cases.map((c: { id: string }) => c.id),
      ['q1', 'q2', 'q3']
    );
    for (const c of stored.cases.slice(0, 2)) assert.equal(samplesOf(c), 2 * PAIRED_SAMPLES);
    assert.equal(samplesOf(stored.cases[2]), run.judged.q3);
    assert.ok(run.judged.q3 > 0);
    assert.deepEqual(stored.partial, { incomplete: 'nell/q3', notStarted: ['nell/q4', 'nell/q5'] });
    assert.equal(stored.spend.calls, run.made());
    // The jobs already running finish, two calls each at most, and no new one starts.
    assert.notEqual(run.failedAt(), null);
    const later = run.made() - run.failedAt()! - 1;
    assert.ok(later <= 2 * AT_ONCE, `${later} calls after the failure`);
  }
});

test('when every call in the third of five cases fails, the two before it are still saved whole', async () => {
  const run = failIn('q3', 'answer', true);
  const input = fixture({ ...changed, cases: 5 });
  const file = join(input.after, 'paired-answers.json');
  await assert.rejects(pairedRun(input), (e: Error) => {
    assert.match(e.message, /^nell\/q3 stopped the run: the before answer 1 failed \(failed\)\./);
    assert.ok(e.message.includes(`saved in ${file}, marked partial`), e.message);
    assert.ok(e.message.includes('0 paid answers were left out'), e.message);
    return true;
  });
  assert.ok(existsSync(file));
  const stored = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(
    stored.cases.map((c: { id: string }) => c.id),
    ['q1', 'q2', 'q3']
  );
  for (const c of stored.cases.slice(0, 2)) {
    assert.equal(c.before.length, PAIRED_SAMPLES);
    assert.equal(c.after.length, PAIRED_SAMPLES);
  }
  assert.deepEqual([stored.cases[2].before.length, stored.cases[2].after.length], [0, 0]);
  assert.equal(run.judged.q3, undefined);
  assert.deepEqual(stored.partial, { incomplete: 'nell/q3', notStarted: ['nell/q4', 'nell/q5'] });
  assert.equal(stored.spend.calls, run.made());
});

test('an earlier case that read the same does not alone make a stopped run write a file', async () => {
  failIn('q2', 'answer', true);
  const input = fixture({ ...changed, cases: 2 });
  // q1's contexts match, so it reads the same with no call and holds no sample.
  writeFileSync(
    join(input.after, 'nell', 'q1.json'),
    readFileSync(join(input.before, 'nell', 'q1.json'))
  );
  await assert.rejects(pairedRun(input), {
    message:
      'nell/q2 stopped the run: the before answer 1 failed (failed). No sample finished, so no ' +
      'answers file was written; 0 paid answers were left out, answered but not judged.'
  });
  assert.ok(!existsSync(join(input.after, 'paired-answers.json')));
});

test('a stopped case keeps each finished sample on the side it was asked for', async () => {
  // Whichever after answer reaches the AI first fails; the before answers all finish first or beside it.
  let failed = false;
  const fake = fakeCli(
    async (run: CliRun) => {
      if (run.args.includes('--help')) return HELP;
      if (run.args.includes('--json-schema'))
        return { value: { verdicts: [{ statement: 1, verdict: 'made' }] } };
      const after = run.input.includes('Thursday, November 26');
      if (after && !failed) {
        failed = true;
        // It fails a moment late, so the samples started beside it finish whatever the machine's load.
        await new Promise((r) => setTimeout(r, 200));
        return { code: 1 };
      }
      return { text: after ? 'After.' : 'Before.' };
    },
    { answersProbes: true }
  );
  useCliRunner(fake.runner);
  const input = fixture(changed);
  await assert.rejects(pairedRun(input), /nell\/who stopped the run: the after answer \d+ failed/);
  const [c] = JSON.parse(readFileSync(join(input.after, 'paired-answers.json'), 'utf8')).cases;
  assert.deepEqual(
    c.before.map((x: { answer: string }) => x.answer),
    Array(PAIRED_SAMPLES).fill('Before.')
  );
  assert.ok(c.after.length > 0, 'an after sample finished before the stop');
  assert.ok(
    c.after.every((x: { answer: string }) => x.answer === 'After.'),
    JSON.stringify(c.after)
  );
});

test('a stopped run whose answers cannot be written never says they are saved', async () => {
  failIn('q2', 'judge');
  const input = fixture({ ...changed, cases: 3 });
  const file = join(input.after, 'paired-answers.json');
  chmodSync(input.after, 0o555);
  try {
    await assert.rejects(pairedRun(input), (e: Error) => {
      assert.ok(!e.message.includes('are saved in'), e.message);
      assert.match(e.message, /^nell\/q2 stopped the run: /);
      assert.ok(e.message.includes(`could not be saved in ${file}: EACCES`), e.message);
      return true;
    });
  } finally {
    chmodSync(input.after, 0o755);
  }
  assert.ok(!existsSync(file));
});

test('a failure in the first case keeps its finished samples, or writes no file when none finished', async () => {
  let run = failIn('q1', 'judge');
  let input = fixture({ ...changed, cases: 5 });
  const file = join(input.after, 'paired-answers.json');
  await assert.rejects(pairedRun(input), (e: Error) => {
    assert.match(e.message, /^nell\/q1 stopped the run: /);
    assert.ok(e.message.includes(`saved in ${file}, marked partial`), e.message);
    return true;
  });
  const stored = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(
    stored.cases.map((c: { id: string }) => c.id),
    ['q1']
  );
  assert.equal(samplesOf(stored.cases[0]), run.judged.q1);
  assert.ok(run.judged.q1 > 0);
  assert.deepEqual(stored.partial, {
    incomplete: 'nell/q1',
    notStarted: ['nell/q2', 'nell/q3', 'nell/q4', 'nell/q5']
  });
  assert.equal(stored.spend.calls, run.made());

  run = failIn('q1', 'answer', true);
  input = fixture({ ...changed, cases: 5 });
  await assert.rejects(pairedRun(input), {
    message:
      'nell/q1 stopped the run: the before answer 1 failed (failed). No sample finished, so no ' +
      'answers file was written; 0 paid answers were left out, answered but not judged.'
  });
  assert.ok(!existsSync(join(input.after, 'paired-answers.json')));
  assert.equal(run.judged.q1, undefined);
});

test('a CLI version that cannot be read stops the run before any call', async () => {
  const { calls } = install();
  const input = fixture(changed);
  input.cliVersion = async () => {
    throw new Error('The CLI gave no version.');
  };
  await assert.rejects(pairedRun(input), /The CLI gave no version/);
  assert.deepEqual(calls(), []);
  assert.ok(!existsSync(join(input.after, 'paired-answers.json')));
});

test('rejudge on a partial file judges the whole cases only and says what it skipped', async () => {
  failIn('q3', 'judge');
  const input = fixture({ ...changed, cases: 5 });
  await assert.rejects(pairedRun(input), /nell\/q3 stopped the run/);
  const { calls } = install('bakery');
  const log = mock.method(console, 'log', () => {});
  let a;
  try {
    a = await rejudge(join(input.after, 'paired-answers.json'), safe);
  } finally {
    log.mock.restore();
  }
  assert.deepEqual(
    log.mock.calls.map((c) => c.arguments[0]),
    [
      'The answers file is partial: nell/q3 stopped its run, so it was skipped, and nell/q4, nell/q5 never started.'
    ]
  );
  assert.equal(calls().length, 4 * PAIRED_SAMPLES);
  assert.deepEqual(
    a.each.map((e) => e.id),
    ['q1', 'q2']
  );
  assert.deepEqual(a.answers, { agree: 4 * PAIRED_SAMPLES, of: 4 * PAIRED_SAMPLES });
  assert.deepEqual(a.partial, { incomplete: 'nell/q3', notStarted: ['nell/q4', 'nell/q5'] });
  assert.equal(
    partialLine(a.partial!),
    'The answers file is partial: nell/q3 stopped its run, so it was skipped, and nell/q4, nell/q5 never started.'
  );
});

test('rejudge refuses a partial mark without its incomplete case and the cases never started', async () => {
  install();
  const marks = [
    { incomplete: 1, notStarted: [] },
    { incomplete: 'nell/q3' },
    { incomplete: 'nell/q3', notStarted: [3] },
    null
  ];
  for (const partial of marks) {
    const file = join(root, `mark-${++n}.json`);
    writeFileSync(file, JSON.stringify({ setup: JUDGED_SETUP, cases: [], partial }));
    await assert.rejects(
      rejudge(file, safe),
      {
        message:
          'The answers file has a partial mark without its incomplete case and the cases never started.'
      },
      JSON.stringify(partial)
    );
  }
});

test('a spend that cannot be counted stops the run after its answers are written', async () => {
  // A row for a call a paired run never makes, recorded while the run is going.
  let planted = false;
  const fake = fakeCli(
    async (run: CliRun) => {
      if (run.args.includes('--help')) return HELP;
      if (!planted) {
        planted = true;
        await mem.startEgress({
          purpose: 'reveal',
          to: 'claude',
          profile: null,
          model: null,
          tools: false,
          bytes: 1,
          withheld: [],
          pieces: null
        });
      }
      return run.args.includes('--json-schema')
        ? { value: { verdicts: [{ statement: 1, verdict: 'made' }] } }
        : { text: 'At the bakery.' };
    },
    { answersProbes: true }
  );
  useCliRunner(fake.runner);
  const input = fixture(changed);
  const file = join(input.after, 'paired-answers.json');
  await assert.rejects(pairedRun(input), {
    message: `Answers saved in ${file}; the spend could not be counted: A ledger row is for reveal, a call a paired run never makes.`
  });
  const stored = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(stored.cases[0].after.length, PAIRED_SAMPLES);
  assert.equal(stored.cases[0].before[0].answer, 'At the bakery.');
  assert.equal('spend' in stored, false);
});

test('a stopped run whose spend cannot be counted says where its answers are, after the stop', async () => {
  const { runner } = failIn('q2', 'judge');
  // A row for a call a paired run never makes, recorded while the run is going.
  let planted = false;
  useCliRunner(async (run: CliRun) => {
    if (!planted && !run.args.includes('--help')) {
      planted = true;
      await mem.startEgress({
        purpose: 'reveal',
        to: 'claude',
        profile: null,
        model: null,
        tools: false,
        bytes: 1,
        withheld: [],
        pieces: null
      });
    }
    return runner(run);
  });
  const input = fixture({ ...changed, cases: 3 });
  const file = join(input.after, 'paired-answers.json');
  await assert.rejects(pairedRun(input), (e: Error) => {
    const lines = e.message.split('\n');
    assert.equal(lines.length, 2);
    assert.match(
      lines[0],
      /^nell\/q2 stopped the run: .* marked partial; 1 paid answer was left out/
    );
    assert.equal(
      lines[1],
      `Answers saved in ${file}; the spend could not be counted: A ledger row is for reveal, a call a paired run never makes.`
    );
    return true;
  });
  const stored = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(stored.partial, { incomplete: 'nell/q2', notStarted: ['nell/q3'] });
  assert.equal('spend' in stored, false);
});

test('a run writes its answers first, then adds its spend', async () => {
  install();
  const input = fixture(changed);
  const file = join(input.after, 'paired-answers.json');
  // Every write the run makes, seen through the named import the script uses.
  const write = mock.method(fs, 'writeFileSync');
  syncBuiltinESMExports();
  try {
    await pairedRun(input);
  } finally {
    write.mock.restore();
    syncBuiltinESMExports();
  }
  const writes = write.mock.calls
    .filter((c) => c.arguments[0] === file)
    .map((c) => JSON.parse(String(c.arguments[1])));
  assert.equal(writes.length, 2);
  assert.equal('spend' in writes[0], false);
  assert.equal(writes[0].cases[0].after.length, PAIRED_SAMPLES);
  assert.deepEqual(writes[1], { ...writes[0], spend: writes[1].spend });
  assert.equal(writes[1].spend.calls, 4 * PAIRED_SAMPLES);
});

/** Nell's one statement, read worse (judged made before the change and not after) or better. */
async function readsOf(way: 'worse' | 'better') {
  install(way === 'worse' ? 'Wednesday, November 25' : 'Thursday, November 26');
  const nextDay = NEXT_DAY;
  const { reads } = await pairedRun(
    fixture({ before: `${TODAY}\nWhere?`, after: `${nextDay}\nWhere?` })
  );
  assert.deepEqual(
    reads.map((r) => r.read),
    [way]
  );
  return reads;
}

const filed = (over: Partial<KnownWorse> = {}): KnownWorse => ({
  persona: 'nell',
  case: 'who',
  statement: 'Nell works at the bakery.',
  cause: 'ruled product change',
  tracker: 'NEW-1',
  ...over
});

test('a worse statement filed in knownWorse prints as Known and the run exits 0', async () => {
  const { lines, exit } = verdict(await readsOf('worse'), [filed()]);
  assert.equal(exit, 0);
  assert.ok(
    lines.includes('Known worse: nell, who, "Nell works at the bakery." (NEW-1)'),
    lines.join('\n')
  );
  assert.ok(lines.includes('1 worse, 0 better, of 1 statements.'), 'the worse is still counted');
});

test('a worse statement not filed fails the run, whatever else the list holds', async () => {
  const reads = await readsOf('worse');
  // Another case, and another persona, each with Nell's words: neither is this statement.
  const others = [filed({ case: 'where' }), filed({ persona: 'ada' })];
  const { lines, exit } = verdict(reads, others);
  assert.equal(exit, 1);
  assert.ok(!lines.some((l) => /^(Known worse|Fixed):/.test(l)), lines.join('\n'));
});

test('a filed statement that no longer reads worse prints as Fixed and fails the run', async () => {
  const reads = await readsOf('better');
  const fixed = verdict(reads, [filed()]);
  assert.equal(fixed.exit, 1);
  assert.ok(
    fixed.lines.some((l) =>
      l.startsWith(
        'Fixed: nell, who, "Nell works at the bakery." (NEW-1) reads better, no longer worse.'
      )
    ),
    fixed.lines.join('\n')
  );
  // An entry whose words its case no longer judges is not true either.
  const reworded = verdict(reads, [filed({ statement: 'Nell bakes.' })]);
  assert.equal(reworded.exit, 1);
  assert.ok(
    reworded.lines.some((l) =>
      l.includes('"Nell bakes." (NEW-1) is not a statement its case judged')
    ),
    reworded.lines.join('\n')
  );
});

test('with nothing filed, a worse statement fails the run and none passes it, as before', async () => {
  const worse = verdict(await readsOf('worse'), []);
  assert.equal(worse.exit, 1);
  assert.deepEqual(worse.lines.slice(0, 1), [
    'worse  nell/who  10 then 0 of 10  "Nell works at the bakery."'
  ]);
  assert.equal(worse.lines.at(-1), '1 worse, 0 better, of 1 statements.');
  const better = verdict(await readsOf('better'), []);
  assert.equal(better.exit, 0);
  assert.equal(better.lines.at(-1), '0 worse, 1 better, of 1 statements.');
});

test('the baseline keeps its known worse list through a no-AI write, and refuses one malformed', () => {
  const base = { date: '2026-11-28', personas: {}, knownLeaks: [], knownWorse: [filed()] };
  assert.deepEqual(readBaseline(base).knownWorse, [filed()]);
  assert.deepEqual(nextBaseline([], readBaseline(base)).knownWorse, [filed()]);
  const { knownWorse: _none, ...without } = base;
  assert.equal('knownWorse' in nextBaseline([], readBaseline(without)), false);
  assert.throws(
    () => readBaseline({ ...base, knownWorse: [filed({ tracker: '' })] }),
    /known worse statement 1 without a persona, case, statement and tracker/
  );
  assert.throws(
    () => readBaseline({ ...base, knownWorse: [{ ...filed(), cause: 'it got worse' }] }),
    /known worse statement 1 whose cause is not one of/
  );
  assert.throws(() => readBaseline({ ...base, knownWorse: {} }), /not a list/);
});

test("each known worse statement in baseline.json is one its case judges, in the run's words", async () => {
  const personas = join(import.meta.dirname, '../../../tools/persona-env/personas');
  const known = readBaselineFile(join(personas, '../baseline.json'))?.knownWorse ?? [];
  const { statementsOf } = await import('../src/lib/server/evals/judge.ts');
  const guards = JSON.parse(readFileSync(join(personas, '../guards.json'), 'utf8'));
  for (const k of known) {
    const persona = JSON.parse(readFileSync(join(personas, `${k.persona}.json`), 'utf8'));
    const golden = readCases(persona, guards).find((c) => c.id === k.case);
    assert.ok(golden, `${k.persona}/${k.case} is a golden case`);
    const days = runDaysOf(persona);
    const words = statementsOf(golden).map((st) => fillPlaceholders(st.text, days));
    assert.ok(words.includes(k.statement), `${k.persona}/${k.case} judges "${k.statement}"`);
  }
});

test("a script's own folder: childHome sets its homes and holds the keychain in this process", async () => {
  const { secretStore, useSecretStore } = await import('@uuli/platform');
  const { childHome } = await import('../scripts/child-home.ts');
  const names = ['UULI_HOME', 'UULI_SCAN_HOME', 'UULI_NO_WATCH'] as const;
  const before = Object.fromEntries(names.map((n) => [n, process.env[n]]));
  const kept = secretStore();
  // With no store set, a sandbox falls back to its own shared store: childHome must set its own.
  useSecretStore(null);
  const fallback = secretStore();
  const work = join(root, 'child');
  try {
    childHome(work);
    assert.deepEqual(
      names.map((n) => process.env[n]),
      [join(work, 'uuli'), join(work, 'home'), '1']
    );
    assert.ok(existsSync(join(work, 'uuli')), 'the data folder is made');
    const store = secretStore();
    assert.ok(store && store !== fallback, 'childHome set a store of its own');
    const id = { service: 'ai.uuli.test', account: 'child', label: 'A test secret' };
    assert.equal(await store.save(id, 'kept here'), true);
    assert.equal(await store.read(id), 'kept here');
    assert.equal(await fallback?.read(id), null, 'nothing reached any other store');
  } finally {
    useSecretStore(kept);
    for (const n of names) {
      if (before[n] === undefined) delete process.env[n];
      else process.env[n] = before[n];
    }
  }
});
