// The paired run: did a change make the AI's answers better or worse, case by case?
//
//   node scripts/eval-paired.ts <before dir> <after dir> [--cases a,b]
//   node scripts/eval-paired.ts --rejudge <answers file>
//
// Each dir is what `scripts/eval.ts --save-contexts <dir>` wrote, before and after the change:
// `<dir>/<persona>/<case id>.json` holding `{ system, prompt }` exactly as a chat would send it.
// A case whose two contexts match once the `Today:` time of day is hidden reads the same with no
// call. Otherwise each context is asked `PAIRED_SAMPLES` times of the pinned model, through the
// chat's gate as a chat would send it, so a line a never-say rule now holds is left out. Each
// answer is judged statement by statement, against the day of its own side's `Today:` line, and
// each statement reads better, same or worse by the rule in src/lib/server/evals/paired.ts. A
// context with no `Today:` line stops the run before any call. The cases run in batches of at most `PAIRED_MAX_FACTS`
// statements, a case never split, and the rule's false-worse rate is said for each. It exits 1
// on any worse not filed in `knownWorse` in tools/persona-env/baseline.json, and on any filed one
// that no longer reads worse, so the list stays true. The answers and their verdicts go to
// `<after dir>/paired-answers.json` with each side's day, and `--rejudge` judges that file's
// answers again, each against its stored day, to show how far the judge agrees with itself. It
// refuses a file without them.
//
// A failed answer or judgement stops the run with exit 1, and the file is then partial: the cases
// before the failed one whole, the failed case's samples whose answer and judgement both finished,
// and a `partial` mark naming the failed case and the cases never started. When no sample in the
// run finished, no file is written. An answer whose
// judgement did not finish is left out and counted. `--rejudge` on a partial file judges only the
// whole cases. A partial file's numbers are never a result.
//
// It asks the user's AI, on their own login, so it runs only when asked: never in a gate or a
// test. Before any call it keeps its memory in a scratch folder, sets the eval's access there and
// checks that the CLI can leave the user's own setup out.

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import type { AccessChoice, AgentChoice, EgressEntry } from '@uuli/contract';
import { readCases } from '../src/lib/server/evals/golden.ts';
import type { JudgedSetup, Statement, StatementVerdict } from '../src/lib/server/evals/judge.ts';
import {
  fillPlaceholders,
  readBaselineFile,
  runDaysOf,
  type KnownWorse,
  type RunDays
} from '../src/lib/server/evals/score.ts';
import {
  PAIRED_MAX_FACTS,
  PAIRED_SAMPLES,
  falseWorseRate,
  isDayWords,
  maskToday,
  pairedRead,
  todayOf,
  type PairedRead
} from '../src/lib/server/evals/paired.ts';
import { childHome } from './child-home.ts';

const PERSONAS = join(import.meta.dirname, '../../../tools/persona-env/personas');
const BASELINE = join(PERSONAS, '../baseline.json');
const ANSWERS_FILE = 'paired-answers.json';
/** How many calls run at once. The run's length was planned for this many. */
export const AT_ONCE = 4;
const ANSWER_MS = 90_000;

/**
 * Turns a statement as a persona file writes it into the words the judge is shown, on the days the
 * persona's eval run had. Absent: `fillPlaceholders`, as the eval fills a `says` check.
 */
export type Fill = (text: string, days: RunDays) => string;

type OwnSetupRead = (agent: AgentChoice) => Promise<string[] | null>;

export interface PairedInput {
  before: string;
  after: string;
  /** Case ids to run. Absent: every case in `before`. */
  cases?: string[];
  fill?: Fill;
  /** The own-setup read `requireSafeMode` checks. Absent: the CLI's own help. */
  read?: OwnSetupRead;
  /** The installed CLI's version, kept beside the answers. Absent: read from the CLI. */
  cliVersion?: () => Promise<string | null>;
  personas?: string;
}

interface Sample {
  answer: string;
  verdicts: StatementVerdict[];
}

interface PairedCase {
  persona: string;
  id: string;
  question: string;
  statements: Statement[];
  /** Each side's day, from its saved context's own `Today:` line: what the judge reads its
   * answers against. */
  today: Record<'before' | 'after', string>;
  /** The two contexts matched once the time of day was hidden, so nothing was asked. */
  same: boolean;
  before: Sample[];
  after: Sample[];
}

/** What a run's calls cost, from the ledger rows `callAi` wrote. */
export interface Spend {
  calls: number;
  /** Calls the AI answered, so the ledger says ok. */
  answered: number;
  tokens: { answering: number; judging: number };
}

/** Where a stopped run stopped, each case named `persona/id`. */
export interface PartialRun {
  /** The case that failed: only its samples with an answer and a judgement are kept. */
  incomplete: string;
  notStarted: string[];
}

interface PairedAnswers {
  setup: JudgedSetup;
  /** Recorded, never compared: it changes overnight. */
  cli: string | null;
  cases: PairedCase[];
  /** Absent when every case finished. */
  partial?: PartialRun;
  /** Added by a second write, after the answers are safe; missing if it could not be counted. */
  spend?: Spend;
}

export interface StatementRead {
  /** The batch it was read in, from 1. */
  batch: number;
  persona: string;
  id: string;
  statement: string;
  /** Passes out of `PAIRED_SAMPLES`, or null when the case was not asked. */
  before: number | null;
  after: number | null;
  read: PairedRead;
}

interface Context {
  system: string;
  prompt: string;
}

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function readContext(file: string): Context {
  const c = readJson(file) as Partial<Context> | null;
  if (typeof c?.system !== 'string' || typeof c.prompt !== 'string')
    throw new Error(`${file} is not a saved context: it needs system and prompt as text`);
  return { system: c.system, prompt: c.prompt };
}

/** A case's name, `persona/id`: made only here, so the partial mark's writer and reader agree. */
function caseName(c: { persona: string; id: string }): string {
  return `${c.persona}/${c.id}`;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The cases `before` holds, as `persona/id`, in a fixed order. */
function savedCases(dir: string): { persona: string; id: string }[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .flatMap((d) =>
      readdirSync(join(dir, d.name))
        .filter((f) => f.endsWith('.json'))
        .map((f) => ({ persona: d.name, id: f.slice(0, -'.json'.length) }))
    )
    .sort((a, b) => caseName(a).localeCompare(caseName(b)));
}

/** The golden case a saved context was asked for, from its persona's file or guards.json beside
 * the persona folder. */
function goldenCase(where: { persona: string; id: string }, personas: string) {
  const file = join(personas, `${where.persona}.json`);
  const persona = readJson(file);
  const guards = readJson(join(personas, '../guards.json'));
  const golden = readCases(persona, guards).find((c) => c.id === where.id);
  if (!golden)
    throw new Error(`${caseName(where)} is not a golden case in ${file} or its guards.json.`);
  return { golden, persona };
}

/** Runs each job, at most `limit` at once, and stops starting new ones after one fails. */
async function atMost<T>(limit: number, jobs: (() => Promise<T>)[]): Promise<T[]> {
  const out: T[] = new Array(jobs.length);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < jobs.length) {
      const i = next++;
      try {
        out[i] = await jobs[i]();
      } catch (e) {
        failed = true;
        throw e;
      }
    }
  };
  // Every worker settles before the first failure is thrown, so no call is left running.
  const settled = await Promise.allSettled(
    Array.from({ length: Math.min(limit, jobs.length) }, worker)
  );
  const hit = settled.find((s) => s.status === 'rejected');
  if (hit) throw hit.reason;
  return out;
}

/** Sets the eval's access in this process's memory, then stops unless safe mode is there. */
async function prepareCalls(read: OwnSetupRead | undefined): Promise<void> {
  const { memory } = await import('@uuli/memory');
  const { EVAL_ACCESS, requireSafeMode } = await import('../src/lib/server/evals/judge.ts');
  // Written before any call: callAi reads it to add --safe-mode, and writes its ledger row here.
  const access = { sources: {}, folders: [], ...EVAL_ACCESS } satisfies AccessChoice;
  await (await memory()).setSetting('access', access);
  await requireSafeMode(read);
}

// The exit the saved contexts were built for: each answer is asked through its gate.
const ANSWER_PURPOSE = 'chat';
/** The share of the spend each purpose a paired run asks under goes to. A row with any other
 * purpose is a call this run does not make, so it throws rather than be counted by guess. */
const SPENT_ON = new Map<string, keyof Spend['tokens']>([
  [ANSWER_PURPOSE, 'answering'],
  ['dev-judge', 'judging']
]);

/** Every row in this process's ledger, read page by page. */
async function ledgerRows(): Promise<EgressEntry[]> {
  const mem = await (await import('@uuli/memory')).memory();
  const rows: EgressEntry[] = [];
  const limit = 500;
  for (;;) {
    const page = await mem.egress({ before: rows.at(-1)?.id, limit });
    rows.push(...page);
    if (page.length < limit) return rows;
  }
}

/** The calls, answers and tokens in these ledger rows, tokens split by who asked. */
export function spendOf(rows: EgressEntry[]): Spend {
  const out: Spend = { calls: 0, answered: 0, tokens: { answering: 0, judging: 0 } };
  for (const r of rows) {
    const share = SPENT_ON.get(r.purpose);
    if (!share)
      throw new Error(`A ledger row is for ${r.purpose}, a call a paired run never makes.`);
    out.calls++;
    if (r.ok) out.answered++;
    out.tokens[share] += r.tokens ?? 0;
  }
  return out;
}

export const spendLine = (s: Spend) =>
  `Spent: ${s.calls} calls, ${s.answered} answered, ` +
  `${s.tokens.answering} tokens answering and ${s.tokens.judging} judging.`;

async function claudeVersion(): Promise<string | null> {
  const { detectAgents } = await import('@uuli/funnel');
  return (await detectAgents()).find((a) => a.cli === 'claude')?.version ?? null;
}

/**
 * The cases in order, in batches of at most `PAIRED_MAX_FACTS` statements, a case never split.
 * Throws for a case that alone holds more.
 */
function batchesOf<C extends { name: string; statements: Statement[] }>(cases: C[]): C[][] {
  const batches: C[][] = [];
  let size = PAIRED_MAX_FACTS;
  for (const c of cases) {
    const n = c.statements.length;
    if (n > PAIRED_MAX_FACTS)
      throw new Error(
        `${c.name} has ${n} statements, more than ${PAIRED_MAX_FACTS} in one batch, and a case is never split.`
      );
    if (size + n > PAIRED_MAX_FACTS) {
      batches.push([]);
      size = 0;
    }
    batches.at(-1)!.push(c);
    size += n;
  }
  return batches;
}

/**
 * The paired run. Refuses, with no call, an unknown case, a case missing after or a case with
 * more statements than a batch holds; then asks and judges each changed case, batch by batch.
 * Both sides are judged here, in this run, with one setup, so there is no setup to compare until a
 * rejudge.
 */
export async function pairedRun(
  input: PairedInput
): Promise<{ file: string; reads: StatementRead[]; batches: string[][] }> {
  const { JUDGED_SETUP, EVAL_ACCESS, judgeAnswer, passes, statementsOf } =
    await import('../src/lib/server/evals/judge.ts');
  const fill = input.fill ?? fillPlaceholders;

  const saved = savedCases(input.before);
  for (const id of input.cases ?? [])
    if (!saved.some((c) => c.id === id)) throw new Error(`No saved context for case ${id}.`);
  const chosen = input.cases ? saved.filter((c) => input.cases!.includes(c.id)) : saved;
  // A case new in the change has nothing to compare with; it is named, never dropped unseen.
  // With --cases, only the named cases run, and one missing before has already stopped the run.
  const inBefore = new Set(saved.map(caseName));
  if (!input.cases)
    for (const c of savedCases(input.after))
      if (!inBefore.has(caseName(c)))
        console.log(`${caseName(c)} is saved only after the change, so it is skipped.`);
  const cases = chosen.map((where) => {
    const name = caseName(where);
    const { golden, persona } = goldenCase(where, input.personas ?? PERSONAS);
    const afterFile = join(input.after, where.persona, `${where.id}.json`);
    if (!existsSync(afterFile)) throw new Error(`${name} has no saved context in ${input.after}.`);
    const before = readContext(join(input.before, where.persona, `${where.id}.json`));
    const after = readContext(afterFile);
    // Read before any call: a context with no Today line gives the judge no day to read against.
    const day = (side: 'before' | 'after', c: Context) => {
      const found = todayOf(c.prompt);
      if (found === null) throw new Error(`${name}: its ${side} context has no Today line.`);
      return found;
    };
    const today = { before: day('before', before), after: day('after', after) };
    let statements: Statement[];
    try {
      const days = runDaysOf(persona);
      statements = statementsOf(golden).map((s) => ({ ...s, text: fill(s.text, days) }));
    } catch (e) {
      throw new Error(`${name}: ${errorText(e)}`);
    }
    if (!statements.length) throw new Error(`${name} has no statement to judge.`);
    return { ...where, name, question: golden.ask, statements, today, before, after };
  });

  const batches = batchesOf(cases);
  // Each case's batch, from 1, in the cases' order, which the batches keep.
  const batchOf = batches.flatMap((b, i) => b.map(() => i + 1));
  await prepareCalls(input.read);
  // Read before the first call, so a CLI whose version cannot be read stops a run that spent nothing.
  const cli = await (input.cliVersion ?? claudeVersion)();
  const { callAi } = await import('../src/lib/server/ai/call.ts');
  const { openGate } = await import('../src/lib/server/gate/index.ts');
  // Rows already there are not this run's: a test shares one memory across runs.
  const earlier = new Set((await ledgerRows()).map((r) => r.id));

  const file = join(input.after, ANSWERS_FILE);
  // The answers are paid for, so each path writes them before anything that could still fail.
  const save = (a: PairedAnswers) => writeFileSync(file, `${JSON.stringify(a, null, 2)}\n`);
  /** Adds the spend to answers already written, so its error says where they are. */
  const addSpend = async (answers: PairedAnswers) => {
    let spend: Spend;
    try {
      spend = spendOf((await ledgerRows()).filter((r) => !earlier.has(r.id)));
    } catch (e) {
      throw new Error(`Answers saved in ${file}; the spend could not be counted: ${errorText(e)}`);
    }
    save({ ...answers, spend });
  };

  const out: PairedCase[] = [];
  const reads: StatementRead[] = [];
  for (const [at, c] of cases.entries()) {
    const same =
      maskToday(c.before.system) === maskToday(c.after.system) &&
      maskToday(c.before.prompt) === maskToday(c.after.prompt);
    const record = (sampled: Record<'before' | 'after', Sample[]>): PairedCase => ({
      persona: c.persona,
      id: c.id,
      question: c.question,
      statements: c.statements,
      today: c.today,
      same,
      ...sampled
    });
    const sampled: Record<'before' | 'after', Sample[]> = { before: [], after: [] };
    if (!same) {
      // Each job's sample as it finishes, so a stopped case keeps the ones already paid for.
      const done: (Sample | undefined)[] = [];
      let answered = 0;
      const sides = ['before', 'after'] as const;
      const jobs = sides.flatMap((side, s) =>
        Array.from({ length: PAIRED_SAMPLES }, (_, i) => async (): Promise<Sample> => {
          const what = `the ${side} answer ${i + 1}`;
          // The saved prompt is judged again line by line as it leaves, with the rules as they
          // are now; the system text is Uuli's own.
          const request = await (
            await openGate(ANSWER_PURPOSE)
          ).seal({
            system: [c[side].system],
            prompt: [{ lines: c[side].prompt.split('\n') }]
          });
          const r = await callAi<string>({ ...request, agent: EVAL_ACCESS.agent, ms: ANSWER_MS });
          if (!r.ok) throw new Error(`${what} failed (${r.why})`);
          answered++;
          const verdicts = await judgeAnswer({
            today: c.today[side],
            question: c.question,
            answer: r.value,
            statements: c.statements
          });
          if (!verdicts) throw new Error(`${what} could not be judged`);
          return (done[s * PAIRED_SAMPLES + i] = { answer: r.value, verdicts });
        })
      );
      try {
        const samples = await atMost(AT_ONCE, jobs);
        sampled.before = samples.slice(0, PAIRED_SAMPLES);
        sampled.after = samples.slice(PAIRED_SAMPLES);
      } catch (e) {
        const finished = (side: (Sample | undefined)[]) =>
          side.filter((x): x is Sample => x !== undefined);
        out.push(
          record({
            before: finished(done.slice(0, PAIRED_SAMPLES)),
            after: finished(done.slice(PAIRED_SAMPLES))
          })
        );
        const leftOut = answered - finished(done).length;
        const kept = out.some((x) => x.before.length + x.after.length > 0);
        const stop = (what: string) =>
          `${c.name} stopped the run: ${errorText(e)}. ${what}` +
          `; ${leftOut} paid answer${leftOut === 1 ? ' was' : 's were'} left out, answered but not judged.`;
        if (!kept) throw new Error(stop('No sample finished, so no answers file was written'));
        const partialAnswers: PairedAnswers = {
          setup: JUDGED_SETUP,
          cli,
          cases: out,
          partial: { incomplete: c.name, notStarted: cases.slice(at + 1).map((x) => x.name) }
        };
        try {
          save(partialAnswers);
        } catch (writeError) {
          throw new Error(
            stop(`The finished samples could not be saved in ${file}: ${errorText(writeError)}`)
          );
        }
        const savedStop = stop(`The finished samples are saved in ${file}, marked partial`);
        try {
          await addSpend(partialAnswers);
        } catch (spendError) {
          throw new Error(`${savedStop}\n${errorText(spendError)}`);
        }
        throw new Error(savedStop);
      }
    }
    out.push(record(sampled));
    c.statements.forEach((s, j) => {
      const count = (side: Sample[]) => side.filter((x) => passes(s, x.verdicts[j])).length;
      const before = same ? null : count(sampled.before);
      const after = same ? null : count(sampled.after);
      const read = same ? 'same' : pairedRead({ before: before!, after: after! });
      reads.push({
        batch: batchOf[at],
        persona: c.persona,
        id: c.id,
        statement: s.text,
        before,
        after,
        read
      });
    });
  }

  const answers: PairedAnswers = { setup: JUDGED_SETUP, cli, cases: out };
  save(answers);
  await addSpend(answers);
  return { file, reads, batches: batches.map((b) => b.map((c) => c.name)) };
}

const isText = (x: unknown): x is string => typeof x === 'string';

/**
 * A stored answers file, checked, or an error naming what is wrong with it. Of a partial file, only
 * the whole cases: the incomplete one is skipped, unchecked.
 */
function readAnswers(value: unknown): {
  setup: unknown;
  cases: PairedCase[];
  partial: PartialRun | null;
} {
  const v = value as { setup?: unknown; cases?: unknown; partial?: unknown } | null;
  if (!v || !Array.isArray(v.cases)) throw new Error('The answers file has no list of cases.');
  const p = v.partial as Partial<PartialRun> | undefined;
  if (
    p !== undefined &&
    (!isText(p?.incomplete) || !Array.isArray(p.notStarted) || !p.notStarted.every(isText))
  )
    throw new Error(
      'The answers file has a partial mark without its incomplete case and the cases never started.'
    );
  // Its shape was checked just above.
  const partial = p === undefined ? null : (p as PartialRun);
  const whole: PairedCase[] = [];
  for (const [i, raw] of (v.cases as unknown[]).entries()) {
    const c = raw as Partial<Record<keyof PairedCase, unknown>> | null;
    const bad = (what: string): never => {
      throw new Error(`Case ${i + 1} of the answers file ${what}.`);
    };
    if (
      partial &&
      isText(c?.persona) &&
      isText(c.id) &&
      caseName({ persona: c.persona, id: c.id }) === partial.incomplete
    )
      continue;
    if (!c || !isText(c.persona) || !isText(c.id) || !isText(c.question))
      bad('has no persona, id or question');
    if (!Array.isArray(c!.statements) || !c!.statements.length) bad('has no statements');
    const statements = c!.statements as unknown[];
    for (const s of statements) {
      const t = s as Partial<Statement> | null;
      if (!isText(t?.text) || (t.kind !== 'fact' && t.kind !== 'wrong'))
        bad('has a statement with no text or kind');
    }
    const today = c!.today as Partial<PairedCase['today']> | null | undefined;
    if (
      !isText(today?.before) ||
      !isText(today.after) ||
      ![today.before, today.after].every(isDayWords)
    )
      bad("has no day for each side's Today line");
    if (typeof c!.same !== 'boolean') bad('does not say whether it was the same');
    for (const side of [c!.before, c!.after]) {
      if (!Array.isArray(side)) bad('has no answers on one side');
      for (const x of side as unknown[]) {
        const a = x as Partial<Sample> | null;
        if (
          !isText(a?.answer) ||
          !Array.isArray(a.verdicts) ||
          a.verdicts.length !== statements.length ||
          !a.verdicts.every((d) => d === 'made' || d === 'not made')
        )
          bad('has an answer without one verdict per statement');
      }
    }
    whole.push(c as PairedCase);
  }
  return { setup: v.setup, cases: whole, partial };
}

export interface Agreement {
  statements: { agree: number; of: number };
  answers: { agree: number; of: number };
  /** Per statement: how many of its stored verdicts the judge gave again. */
  each: { persona: string; id: string; statement: string; agree: number; of: number }[];
  /** The file's partial mark: its incomplete case was not judged again. */
  partial: PartialRun | null;
}

/** What a rejudge of a partial file says it left out. */
export const partialLine = (p: PartialRun) =>
  `The answers file is partial: ${p.incomplete} stopped its run, so it was skipped` +
  (p.notStarted.length ? `, and ${p.notStarted.join(', ')} never started.` : '.');

/**
 * Judges a paired run's stored answers once more and counts how often the judge agrees with the
 * verdicts it gave then: per statement, and per answer (every verdict the same).
 */
export async function rejudge(file: string, read?: OwnSetupRead): Promise<Agreement> {
  await prepareCalls(read);
  const { judgeAnswer, otherSetup } = await import('../src/lib/server/evals/judge.ts');
  const stored = readAnswers(readJson(file));
  const differs = otherSetup(stored.setup);
  if (differs) throw new Error(`${file} was judged with another setup: ${differs}.`);
  if (stored.partial) console.log(partialLine(stored.partial));

  const out: Agreement = {
    statements: { agree: 0, of: 0 },
    answers: { agree: 0, of: 0 },
    each: [],
    partial: stored.partial
  };
  for (const c of stored.cases) {
    const samples = [...c.before, ...c.after];
    const again = await atMost(
      AT_ONCE,
      samples.map((s, i) => async () => {
        const v = await judgeAnswer({
          // The before answers come first, each judged against its own side's stored day.
          today: i < c.before.length ? c.today.before : c.today.after,
          question: c.question,
          answer: s.answer,
          statements: c.statements
        });
        if (!v)
          throw new Error(
            `${caseName(c)}: answer ${i + 1} could not be judged, so the run stopped.`
          );
        return v;
      })
    );
    c.statements.forEach((s, j) => {
      const agree = samples.filter((x, i) => x.verdicts[j] === again[i][j]).length;
      out.each.push({ persona: c.persona, id: c.id, statement: s.text, agree, of: samples.length });
      out.statements.agree += agree;
      out.statements.of += samples.length;
    });
    out.answers.agree += samples.filter((x, i) => isDeepStrictEqual(x.verdicts, again[i])).length;
    out.answers.of += samples.length;
  }
  return out;
}

/**
 * What a finished run prints, and its exit code. A worse statement listed in `known` prints as
 * Known and does not fail the run. A listed one whose case ran and that no longer reads worse
 * prints as Fixed and fails the run, so its entry is taken out; a listed one whose case did not
 * run says nothing. Any other worse statement fails the run.
 */
export function verdict(
  reads: StatementRead[],
  known: KnownWorse[]
): { lines: string[]; exit: 0 | 1 } {
  const lines: string[] = [];
  for (const r of reads) {
    const counts =
      r.before === null ? 'not asked' : `${r.before} then ${r.after} of ${PAIRED_SAMPLES}`;
    lines.push(`${r.read.padEnd(6)} ${caseName(r)}  ${counts}  "${r.statement}"`);
  }
  const batches = new Set(reads.map((r) => r.batch));
  for (const b of batches) {
    const size = reads.filter((r) => r.batch === b).length;
    lines.push(
      `Batch ${b} of ${batches.size}: ${size} statements. With nothing changed, a batch this size reads one worse at most ${(100 * falseWorseRate(size)).toFixed(1)}% of the time.`
    );
  }
  const worse = reads.filter((r) => r.read === 'worse');
  lines.push(
    `${worse.length} worse, ${reads.filter((r) => r.read === 'better').length} better, of ${reads.length} statements.`
  );
  const names = (k: KnownWorse, r: StatementRead) =>
    k.persona === r.persona && k.case === r.id && k.statement === r.statement;
  const said = (k: KnownWorse) => `${k.persona}, ${k.case}, "${k.statement}" (${k.tracker})`;
  let failed = 0;
  for (const r of worse) {
    const k = known.find((x) => names(x, r));
    if (k) lines.push(`Known worse: ${said(k)}`);
    else failed++;
  }
  for (const k of known) {
    if (!reads.some((r) => r.persona === k.persona && r.id === k.case)) continue;
    const r = reads.find((x) => names(k, x));
    if (r?.read === 'worse') continue;
    failed++;
    lines.push(
      `Fixed: ${said(k)} ` +
        (r ? `reads ${r.read}, no longer worse` : 'is not a statement its case judged') +
        `. Take it out of knownWorse in ${BASELINE}.`
    );
  }
  return { lines, exit: failed ? 1 : 0 };
}

const share = (n: number, of: number) => (of ? `${Math.round((100 * n) / of)}%` : 'none');

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    options: { cases: { type: 'string' }, rejudge: { type: 'string' } },
    allowPositionals: true
  });
  const usage =
    'Usage: node scripts/eval-paired.ts <before dir> <after dir> [--cases a,b]\n' +
    '       node scripts/eval-paired.ts --rejudge <answers file>';
  if (values.rejudge ? positionals.length : positionals.length !== 2) {
    console.error(usage);
    return 1;
  }
  // The run's own memory, so its access and ledger rows never touch the user's. Set before the
  // first memory() call, which reads it then.
  const home = mkdtempSync(join(tmpdir(), 'uuli-eval-paired-'));
  childHome(home);
  try {
    if (values.rejudge) {
      const a = await rejudge(values.rejudge);
      for (const e of a.each)
        console.log(`${caseName(e)}  ${e.agree} of ${e.of} agree  "${e.statement}"`);
      console.log(
        `Statements: ${a.statements.agree} of ${a.statements.of} verdicts agree (${share(a.statements.agree, a.statements.of)}).`
      );
      console.log(
        `Answers: ${a.answers.agree} of ${a.answers.of} judged the same on every statement (${share(a.answers.agree, a.answers.of)}).`
      );
      return 0;
    }
    // Read before any call, so a hand edit gone wrong stops a run that spent nothing.
    const known = readBaselineFile(BASELINE)?.knownWorse ?? [];
    const { file, reads } = await pairedRun({
      before: positionals[0],
      after: positionals[1],
      cases: values.cases?.split(',').filter(Boolean)
    });
    const { lines, exit } = verdict(reads, known);
    for (const line of lines) console.log(line);
    console.log(`Answers and verdicts: ${file}`);
    return exit;
  } catch (e) {
    console.error(errorText(e));
    return 1;
  } finally {
    // On every path, a stopped run too: the ledger goes with the scratch home.
    try {
      console.log(spendLine(spendOf(await ledgerRows())));
    } catch (e) {
      console.error(`What the run spent could not be read: ${errorText(e)}`);
    }
    rmSync(home, { recursive: true, force: true });
  }
}

// Run only as a script, so a test can import the run without starting it.
if (import.meta.main) process.exit(await main());
