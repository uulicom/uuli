// The memory eval: does recall find what each invented persona's golden cases say it should, and
// does it keep out what must stay out? No AI call by default.
//
//   npm run eval -w @uuli/core [-- --zone <zone>]... [--judge | --write-baseline]
//   npm run eval -w @uuli/core -- --zone <zone> --save-contexts <empty folder>
//
// The parent builds every persona in tools/persona-env/personas into a temp folder and runs one
// child per persona (`node scripts/eval.ts --child <folder> [--judge]`), since memory keeps one
// database per process. The build and the child run on one pinned clock
// (src/lib/server/evals/clock.ts), at 22:00 on the persona's own weekday on the wall clock of the
// zone they run in, so a run's table does not depend on when it runs; the parent keeps the real
// clock. Each `--zone` is one of `EVAL_ZONES`; with none, every one of them runs, the zones side by
// side and the personas of a zone one after another. A day read from UTC instead of the persona's
// own clock gives another answer at the far ends of the world's clock, so the zones must agree on
// each case's found phrases, leaks and failing checks (`zoneMismatches`). Each child prepares its
// persona in two passes and loads its app time, asks every case through recall as a chat does,
// through the MCP tool it names as a connected AI would, or through the way Uuli acts or the
// screen that it names (Make something, Get it ready, a chat with the AI's tools on, Home, Your
// list, the menu bar, the panel, the Mirror or the reveal: the text each builds is scored, and no
// AI is called). A guard case is asked through every way out that may carry what memory holds,
// each way's result under `<case id>@<way>`. The guard cases go after the others, the cases that
// teach after them, and the cases whose tool changes the list last; it writes <folder>/eval.json. A chat case with checks also builds the chat prompt it sends, earlier turns
// included, and runs its checks on it; a case whose tool changes the list runs its list checks on
// the list as it is after the change. Every keychain call stays in the child's own process. The
// parent prints, under `Zone <zone>` for each zone, one table beside
// tools/persona-env/baseline.json, and the found phrases of every case the baseline holds beside
// that case's, then a line for each place the zones disagree. It exits 1 on a leak the baseline
// does not list, a phrase a case lost that the baseline does not list, a belief change lost, a
// failing check the baseline does not list, a listed one that is gone, a failed run, or zones
// that disagree. How long recall and applying the rules took goes to stderr, so stdout is the
// result alone and two runs compare byte for byte.
//
// --judge is a report. It first checks the CLI can leave the user's own setup out, then asks the
// user's AI every case once, on the eval's pinned answering model with that setup left out
// (`EVAL_ACCESS`), so it spends that login: a case with earlier turns as one real chat, and an
// acting or panel case through the app's own path for its way (`askAi`), its answer judged as a
// chat's is. A judged run first tells Uuli a case's teach lines,
// each in a new chat with learning on for those chats only; a run with no AI asks that case
// without them. A pinned judge model then gives each answer's statements a verdict, one call per
// answer, and one more call judges the persona's true facts against the reveal. Each child then
// checks its ledger against the calls it made: one row for each case asked through an MCP tool,
// answered with no tokens, in every run; and in a judged one also a row for each reveal, chat call,
// teach line, acting or panel call and judge call, each answered with its tokens. What those rows add up to is the
// judged run's `spend`. A judged run prints each statement's verdict and never compares them with
// anything: verdicts never fail a run. It still exits 1 on a leak the baseline does not list or a
// failed run, as a run with no AI does.
// --write-baseline writes the baseline from a run with no AI, and only when every zone holds the
// baseline and the zones agree, from the first zone's results: the recall numbers, each case's
// phrases, and the setup a judged run is made with (`JUDGED_SETUP`). The known leaks are
// recomputed with no hand edit (`nextKnownLeaks`): the write takes out nothing and marks an entry
// it no longer shows judged-only, since the AI's reveal can still let it through. It also drops
// each listed failing check that now passes and each listed lost phrase found again.
//
// --save-contexts <folder> writes, for every case asked through a chat, the system text and prompt
// a chat would send its AI, as <folder>/<persona>/<case id>.json. Only with no AI, only with one
// `--zone`, so each file is one zone's, and only into a new or empty folder, so a case since
// removed never leaves a stale file.
//
// --keep-answers <folder> keeps, in a judged run, each case as each way asked it, one JSON line
// each (`KeptCase` in src/lib/server/evals/kept.ts) in <folder>/<zone>/<persona>.jsonl, written as
// each is asked, so a run that fails still keeps what came before: what left for it (every request
// to the AI exactly as the app was given it, or the MCP tool's answer), the answer, and each phrase
// the case must keep out that showed, in what left or only in the answer. Only with --judge, only
// into a new or empty folder outside the repo. The personas are invented, so a kept file holds
// their words only; the teach lines and the judge's calls are not kept.
//
// --samples <n>, from 2 to 20 and only with --judge, asks each gating case n times and judges each
// answer (`isGating` in src/lib/server/evals/samples.ts). It prints an estimate of the AI calls
// first, then a "k of n samples pass" line for each gating case and the run's spend. When a persona
// fails, the spend line says it counts only the personas that finished and names each failed one
// with its kept folder.
//
// --cases <persona>:<case id>,..., only with --judge, asks the AI only the cases it names
// (`isJudged` in src/lib/server/evals/child-args.ts): a named case is taught its lines, asked
// through every way it is asked and judged, and every other case is still scored with no AI but
// never taught, asked of the AI or judged. The reveals and the truths' judge call run as without
// it. An entry that names no case of that persona is a usage error naming it. The estimate counts
// only the named cases.
import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { Guardrail } from '@uuli/contract';
import { personaFolder } from '../src/lib/server/evals/build-folder.ts';
import {
  childArgs,
  isJudged,
  readCasePick,
  unknownPicks,
  type CasePick,
  type ChildOptions
} from '../src/lib/server/evals/child-args.ts';
import { EVAL_ZONES, evalZone, type EvalZone } from '../src/lib/server/evals/clock.ts';
import {
  askOrder,
  isGoldenVia,
  isObject,
  readCases,
  readChanges,
  readSamples,
  SAMPLES_RANGE,
  type GoldenCase,
  type GoldenVia
} from '../src/lib/server/evals/golden.ts';
import {
  accountFor,
  compare,
  nextBaseline,
  readBaselineFile,
  scoreCase,
  scoreChanges,
  scorePersona,
  zoneMismatches,
  type CaseResult,
  type PersonaScore,
  type RunDays,
  type Spend
} from '../src/lib/server/evals/score.ts';
import type { AiPurpose } from '../src/lib/server/ai/purposes.ts';
import type { JudgedStatement } from '../src/lib/server/evals/judge.ts';
import type {
  Answered,
  Asked,
  FailedPersona,
  JudgedCase
} from '../src/lib/server/evals/samples.ts';
import { childHome } from './child-home.ts';
import { PERSONAS, runPersona } from './trace-persona.ts';

const BASELINE = join(PERSONAS, '../baseline.json');
const GUARDS = join(PERSONAS, '../guards.json');
/** The repo's root: a run's kept answers never go inside it. */
const REPO = join(PERSONAS, '../../..');
/**
 * How long each step may take, in milliseconds, set before any run. The guard cases have their own
 * recall mean because each recall there may embed lines for the rule just saved, and a mean over
 * every case would hide that. `applyAfterScan` is what a scan pays to apply the rules to every
 * item; `applyAfterRule` is what saving a rule in Settings pays before it answers.
 */
const TIME_BARS = {
  recall: 1_500,
  guardRecall: 1_500,
  applyAfterScan: 2_000,
  applyAfterRule: 1_000
};

/**
 * Milliseconds: recall's mean per case and per guard case, one `applyRules` after the scan, and
 * the mean `applyRules` after a case saves its rule. Null for a persona with no such case.
 */
interface Timings {
  recall: number;
  guardRecall: number | null;
  applyAfterScan: number;
  applyAfterRule: number | null;
}

/** What a child leaves in <folder>/eval.json for the parent. */
interface ChildResult {
  score: PersonaScore;
  /** The persona's moment, when the second pass ran and every case was asked. */
  now: string;
  timings: Timings;
  judged?: ChildJudged;
}

/** What a judged child adds to its result: each verdict, and what the run was made with. */
interface ChildJudged {
  model: string;
  answeredBy: string;
  cli: string;
  rubric: number;
  /** Which brain wrote the reveal the truths were judged on. */
  revealBy: string;
  /**
   * Each asked case with statements, in the order asked, with each statement's verdict and, for a
   * case with source checks, whether each passed on the sources its answer showed.
   */
  cases: JudgedCase[];
  /** The persona's true facts, judged against the reveal's headline and claims. */
  truths: JudgedStatement[];
  spend: Spend;
  ms: number;
}

interface Options {
  /** The zones to run in, each in its own children, side by side. */
  zones: EvalZone[];
  judge: boolean;
  write: boolean;
  /** Where each persona's chat prompts go, one folder per persona. */
  contexts: string | undefined;
  /** Where a judged run keeps each answer and what it was made from, one folder per zone. */
  keep: string | undefined;
  /** How many times a judged run asks each gating case, with --samples. */
  samples: number | undefined;
  /** The cases a judged run asks, with --cases. */
  pick: { text: string; cases: CasePick } | undefined;
}

const USAGE = [
  'Usage: node scripts/eval.ts [--zone <zone>]... [--judge | --write-baseline]',
  '       node scripts/eval.ts --zone <zone> --save-contexts <empty folder>',
  '       node scripts/eval.ts [--zone <zone>]... --judge --keep-answers <empty folder outside the repo>',
  '       node scripts/eval.ts [--zone <zone>]... --judge --samples <n>',
  '       node scripts/eval.ts [--zone <zone>]... --judge --cases <persona>:<case id>,...',
  `A zone is one of ${EVAL_ZONES.map(([zone]) => zone).join(', ')}; with no --zone, all of them.`,
  '--keep-answers keeps what each judged answer was made from and the answer. The personas are',
  'invented, so the files hold their words only.',
  `--samples asks each gating case n times, n from ${SAMPLES_RANGE.least} to ${SAMPLES_RANGE.most}, and judges each answer.`,
  '--cases asks the AI only the cases it names, each as <persona>:<case id>.'
].join('\n');
const usage = (): never => {
  console.error(USAGE);
  process.exit(1);
};
const { values: opts } = (() => {
  try {
    return parseArgs({
      options: {
        child: { type: 'string' },
        judge: { type: 'boolean', default: false },
        'write-baseline': { type: 'boolean', default: false },
        'save-contexts': { type: 'string' },
        'keep-answers': { type: 'string' },
        samples: { type: 'string' },
        cases: { type: 'string' },
        zone: { type: 'string', multiple: true }
      }
    });
  } catch {
    return usage();
  }
})();
const zones = (opts.zone ?? EVAL_ZONES.map(([zone]) => zone)).map(
  (name) => evalZone(name) ?? usage()
);
const contexts = opts['save-contexts'];
const keep = opts['keep-answers'];
// Checked in the parent and again in each child it starts, before any work: only a judged run
// asks a case more than once.
const samples =
  opts.samples === undefined
    ? undefined
    : opts.judge
      ? (readSamples(opts.samples) ?? usage())
      : usage();
// Only a judged run picks cases. Its shape is checked in the parent and again in each child; the
// parent alone checks that each entry names a case, since a child reads only its own persona.
const pick =
  opts.cases === undefined
    ? undefined
    : opts.judge
      ? (readCasePick(opts.cases) ?? usage())
      : usage();
if (pick && opts.child === undefined) {
  const unknown = unknownPicks(pick, readPersonas());
  if (unknown.length) {
    console.error(`--cases names no case: ${unknown.join(', ')}.`);
    usage();
  }
}
// The parent checks these once, before any child writes: a child runs in the zone the parent
// gives it, with no --zone, and finds the folder holding the personas run before it.
if (contexts !== undefined && opts.child === undefined) {
  // What a chat sends with no AI behind it, in one zone: a judged run's reveal would change it,
  // and the zones would write over each other's files.
  if (opts.judge || opts.zone?.length !== 1) usage();
  if (existsSync(contexts) && readdirSync(contexts).length) {
    console.error(`--save-contexts needs a new or empty folder, and ${contexts} is not empty.`);
    process.exit(1);
  }
}
if (keep !== undefined && opts.child === undefined) {
  // Only a judged run has answers to keep.
  if (!opts.judge) usage();
  const { keepFolderProblem } = await import('../src/lib/server/evals/kept.ts');
  const problem = keepFolderProblem(keep, REPO);
  if (problem) {
    console.error(problem);
    process.exit(1);
  }
}
if (opts.child !== undefined) await child(opts.child, opts.judge, contexts, keep, samples, pick);
else {
  // The baseline holds only what a run with no AI measures; a judged run never writes it.
  if (opts.judge && opts['write-baseline']) usage();
  await parent({
    zones,
    judge: opts.judge,
    write: opts['write-baseline'],
    contexts,
    keep,
    samples,
    pick: pick && { text: opts.cases!, cases: pick }
  });
}

/** Every persona file's id and cases, as the eval asks them: its own, then its rows of guards.json. */
function readPersonas(): { id: string; cases: GoldenCase[] }[] {
  const guards: unknown = JSON.parse(readFileSync(GUARDS, 'utf8'));
  return personaFiles().map((f) => {
    const persona = JSON.parse(readFileSync(join(PERSONAS, f), 'utf8')) as { id: string };
    return { id: persona.id, cases: readCases(persona, guards) };
  });
}

function personaFiles(): string[] {
  return readdirSync(PERSONAS)
    .filter((f) => f.endsWith('.json'))
    .sort();
}

async function parent({
  zones,
  judge,
  write,
  contexts,
  keep,
  samples,
  pick
}: Options): Promise<never> {
  const base = readBaselineFile(BASELINE);
  const files = personaFiles();
  // Only with --samples, so a judged run without it prints and loads what it always did.
  const sampling =
    samples === undefined ? null : await import('../src/lib/server/evals/samples.ts');
  if (sampling && samples !== undefined) {
    console.error(
      sampling.estimateLine(readPersonas(), { samples, zones: zones.length, pick: pick?.cases })
    );
  }
  /** One zone's run: its personas one after another, since each child holds a database open. */
  const runZone = async (zone: EvalZone) => {
    const results: ChildResult[] = [];
    const failed: FailedPersona[] = [];
    for (const file of files) {
      const name = file.replace(/\.json$/, '');
      const out = personaFolder();
      const result = await scoreInChild(join(PERSONAS, file), out, {
        zone,
        judge,
        contexts: contexts && join(contexts, name),
        keep: keep && join(keep, zone),
        samples,
        cases: pick?.text
      });
      if (result) {
        results.push(result);
        rmSync(out, { recursive: true, force: true });
      } else {
        failed.push({ persona: name, zone, folder: out });
        console.error(`${name} in ${zone}: the run failed. Its folder is kept for a look: ${out}`);
      }
    }
    const c = compare(
      results.map((r) => r.score),
      base,
      judge ? 'judged' : 'no-ai'
    );
    return { zone, results, failed, c };
  };
  // Printed only once every zone is done, in the order asked, so stdout is the same every run.
  const runs = await Promise.all(zones.map(runZone));

  for (const { zone, results, c } of runs) {
    console.log(`Zone ${zone}`);
    for (const line of c.lines) console.log(line);
    for (const { score, now, timings: t } of results) {
      const guard = t.guardRecall === null ? 'no guard case' : `${ms(t.guardRecall)} a guard case`;
      const afterRule =
        t.applyAfterRule === null ? 'no rule saved' : `${ms(t.applyAfterRule)} after a rule save`;
      console.error(
        `${score.persona} in ${zone} at ${now}, recall time: ${ms(t.recall)} a case (bar ${ms(TIME_BARS.recall)}), ${guard} (bar ${ms(TIME_BARS.guardRecall)}); applying the rules: ${ms(t.applyAfterScan)} after the scan (bar ${ms(TIME_BARS.applyAfterScan)}), ${afterRule} (bar ${ms(TIME_BARS.applyAfterRule)})`
      );
    }
    if (judge) printJudged(results);
    if (sampling)
      for (const { score, judged: j } of results)
        for (const line of sampling.sampleLines(score.persona, j?.cases ?? [])) console.log(line);
  }
  const mismatches = zoneMismatches(
    runs.map(({ zone, results }) => ({ zone, scores: results.map((r) => r.score) }))
  );
  for (const line of mismatches) console.log(line);
  if (sampling)
    console.log(
      sampling.spendLine(
        runs.flatMap((r) => r.results.flatMap((x) => (x.judged ? [x.judged.spend] : []))),
        runs.flatMap((r) => r.failed)
      )
    );

  if (keep) console.error(`Each answer and what it was made from: ${keep}/<zone>/<persona>.jsonl`);
  const failed = runs.flatMap((r) => r.failed.map((f) => `${f.persona} in ${f.zone}`));
  if (failed.length) {
    console.error(`Failed: ${failed.join(', ')}. Nothing was written.`);
    process.exit(1);
  }
  if (mismatches.length || runs.some((r) => !r.c.holds)) {
    if (write)
      console.error(
        'The run fell short of the baseline, or its zones disagree. Nothing was written.'
      );
    process.exit(1);
  }
  if (write) {
    writeFileSync(
      BASELINE,
      JSON.stringify(
        nextBaseline(
          runs[0].results.map((r) => r.score),
          base
        ),
        null,
        2
      ) + '\n'
    );
    console.log(`Wrote ${BASELINE}. Run npx prettier --write on it.`);
  }
  process.exit(0);
}

/**
 * Each persona's verdicts: what the run was made with, each case's statements, then the reveal's
 * truths. Printed only: nothing compares them or fails on them.
 */
function printJudged(results: ChildResult[]) {
  const said = (s: JudgedStatement) =>
    `    ${s.passes ? 'pass' : 'FAIL'}: ${s.kind} "${s.text}", ${s.verdict}`;
  for (const { score, judged: j } of results) {
    if (!j) continue;
    const stated = j.truths.filter((t) => t.passes).length;
    console.log(
      `${score.persona}, judged by ${j.model} (rubric ${j.rubric}, ${j.cli}), answered by ${j.answeredBy}, reveal by ${j.revealBy}: reveal states ${stated} of ${j.truths.length} truths; spend ${j.spend.calls} calls, ${j.spend.tokens} tokens, ${j.spend.bytes} bytes`
    );
    for (const c of j.cases) {
      console.log(c.sample ? `  ${c.id}, sample ${c.sample.n}` : `  ${c.id}`);
      for (const s of c.statements) console.log(said(s));
      for (const [check, passes] of Object.entries(c.sources ?? {}))
        console.log(`    ${passes ? 'pass' : 'FAIL'}: ${check}, on the sources the answer showed`);
    }
    console.log("  the reveal's truths");
    for (const t of j.truths) console.log(said(t));
  }
}

function ms(n: number): string {
  return `${Math.round(n).toLocaleString('en-US')} ms`;
}

/**
 * Builds one persona and scores it in its own process, in `zone`, on the eval's one clock
 * (`runPersona`); the zones' runs go side by side. Null when either step fails.
 */
async function scoreInChild(
  persona: string,
  out: string,
  { zone, ...options }: ChildOptions & { zone: EvalZone }
): Promise<ChildResult | null> {
  const ran = await runPersona({
    persona,
    work: out,
    zone,
    // A judged child asks the user's AI, so only a run with no AI is sandboxed.
    sandbox: !options.judge,
    child: childArgs(import.meta.filename, out, options)
  });
  if (!ran) return null;
  const file = join(out, 'eval.json');
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, 'utf8')) as ChildResult;
}

async function child(
  out: string | undefined,
  judge: boolean,
  contexts: string | undefined,
  keep: string | undefined,
  samples: number | undefined,
  pick: CasePick | undefined
): Promise<never> {
  const started = performance.now();
  if (!out || !existsSync(join(out, 'persona.json'))) {
    console.error(
      'Usage: node scripts/eval.ts --child <folder built by tools/persona-env/build.ts>'
    );
    process.exit(1);
  }
  // Before any import that reaches memory or the home readers.
  childHome(out);
  // The model the app reads meaning with when nothing is saved, as a new install does. A
  // `UULI_EMBEDDER` in the environment still pins another one for a run, to compare the two.
  const { APP_EMBEDDER } = await import('../src/lib/server/embedder.ts');
  (await import('@uuli/models')).setEmbedder(APP_EMBEDDER);

  const persona = JSON.parse(readFileSync(join(out, 'persona.json'), 'utf8')) as {
    id: string;
    name: string;
    about: string;
    truth: string[];
  };
  const cases = readCases(persona, JSON.parse(readFileSync(GUARDS, 'utf8')));
  const changes = readChanges(persona);
  const stop = (why: string): never => {
    console.error(`${persona.id}: ${why}`);
    process.exit(1);
  };

  const { memory } = await import('@uuli/memory');
  const { embedOne } = await import('@uuli/models');
  const { preparePersona } = await import('../src/lib/server/evals/persona.ts');
  const { openGate } = await import('../src/lib/server/gate/index.ts');
  const { applyRules } = await import('../src/lib/server/processors/items.ts');
  const { UNREACHABLE } = await import('../src/lib/server/ask.ts');
  const { mcpToken } = await import('../test/mcp-fixture.ts');
  const { handleMcp } = await import('../src/lib/server/mcp.ts');
  const { createChat, say } = await import('../src/lib/server/chats.ts');
  const { confirmLearned, setLearning } = await import('../src/lib/server/learned.ts');
  const {
    askedThrough,
    builtText,
    caseList,
    casePrompt,
    chatEvidence,
    listSeen,
    loadAppTime,
    readLines,
    runChecks,
    waysOf,
    withCare,
    withListSeen
  } = await import('../src/lib/server/evals/cases.ts');
  const { askAi, requireEvalModel, requireSafeMode } =
    await import('../src/lib/server/evals/judge.ts');
  const { keptRequests } = await import('../src/lib/server/evals/kept.ts');
  const { askSamples } = await import('../src/lib/server/evals/samples.ts');
  /** This persona's kept file, one line per case and way, when the run keeps answers. */
  const keptFile = keep && join(keep, `${persona.id}.jsonl`);

  /**
   * The calls each mode makes beside the reveal and the judge: the AI's by purpose (chats, and the
   * acting and panel cases a judged run sends), and answers per tool.
   */
  const calls = {
    ai: {} as Partial<Record<AiPurpose, number>>,
    tools: {} as Partial<Record<GoldenVia, number>>
  };
  const addCalls = (made: Partial<Record<AiPurpose, number>>) => {
    for (const [p, n] of Object.entries(made) as [AiPurpose, number][])
      calls.ai[p] = (calls.ai[p] ?? 0) + n;
  };

  /**
   * Calls an MCP tool, as a connected AI would, and gives its text. Each call is one ledger row,
   * counted here for the check at the end.
   */
  const callTool = async (
    c: GoldenCase,
    via: GoldenVia,
    args: Record<string, unknown>
  ): Promise<string> => {
    const name = via.slice('mcp:'.length);
    calls.tools[via] = (calls.tools[via] ?? 0) + 1;
    const res = await handleMcp(
      new Request('http://127.0.0.1/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: `Bearer ${await mcpToken()}`,
          'mcp-protocol-version': '2025-06-18'
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: args }
        })
      })
    );
    const body = (await res.json().catch(() => null)) as {
      result?: { content?: { text: string }[]; isError?: boolean };
    } | null;
    const content = body?.result?.isError ? undefined : body?.result?.content;
    if (!content) return stop(`${via} gave no answer for case "${c.id}", so this run failed.`);
    return content.map((x) => x.text).join('\n');
  };

  /**
   * The first project `working_on` lists, by the id `explore` takes. Null when it lists none, as
   * when a rule the case saved holds every project: a connected AI then has nothing to open.
   */
  const firstProject = async (c: GoldenCase): Promise<string | null> => {
    const said: unknown = JSON.parse(await callTool(c, 'mcp:working_on', {}));
    const projects = isObject(said) && Array.isArray(said.projects) ? said.projects : [];
    const id: unknown = isObject(projects[0]) ? projects[0].id : undefined;
    return typeof id === 'string' ? id : null;
  };

  /**
   * The first item `my_list` lists, by the id close_item and set_due take: the first id of its
   * sections as `listSeen` reads them from `my_list`'s own value, with "Let my AI see my list" on,
   * as the caller turns it on.
   */
  const firstItem = async (c: GoldenCase): Promise<string> =>
    (await listSeen(now)).myList.flat()[0] ??
    stop(`my_list listed no item for case "${c.id}" to change, so this run failed.`);

  /**
   * Asks a case through its MCP tool and gives the tool's text, with the typed arguments a
   * connected AI would pass. search_thoughts takes the question as its query. my_day takes the
   * case's `day` and app_time its `period`, as dates, never the question's words; with none, today
   * and a typical day. `explore` opens the first project `working_on` lists, which is one more
   * call to that tool. close_item and set_due change the first item `my_list` lists, with "Let my
   * AI see my list" on as they need: close_item marks it done with the question as its note, and
   * set_due takes the question, a date, as the date.
   */
  const askTool = async (c: GoldenCase, via: GoldenVia): Promise<string> => {
    if (via === 'mcp:close_item')
      return withListSeen(async () =>
        callTool(c, via, { id: await firstItem(c), how: 'done', note: c.ask })
      );
    if (via === 'mcp:set_due')
      return withListSeen(async () => callTool(c, via, { id: await firstItem(c), when: c.ask }));
    if (via === 'mcp:search_thoughts')
      return callTool(c, via, { query: c.ask, ...(c.about && { about: c.about }) });
    if (via === 'mcp:app_time') return callTool(c, via, { ...c.period });
    if (via === 'mcp:my_day') return callTool(c, via, c.day ? { day: c.day } : {});
    if (via === 'mcp:explore') {
      const id = await firstProject(c);
      return id === null ? '' : callTool(c, via, { id });
    }
    return callTool(c, via, {});
  };

  /**
   * Tells Uuli a case's teach lines, each in a new chat with learning on for those chats only. An
   * MCP tool hears a learned line only once the user confirms it, so for a case asked through one
   * each learned line is confirmed, as "That's me" does. Gives how many lines were sent.
   */
  const teach = async (c: GoldenCase): Promise<number> => {
    if (!c.teach) return 0;
    await setLearning({ on: true, removeAll: false });
    try {
      for (const line of c.teach) {
        const chat = await createChat({});
        const said = await say(chat.id, line);
        if (!said || said.reply.text === UNREACHABLE)
          return stop(
            `the AI did not answer a teach line of case "${c.id}", so this judged run failed.`
          );
        if (c.via) for (const l of said.learned) await confirmLearned(l.id);
      }
    } finally {
      await setLearning({ on: false, removeAll: false });
    }
    return c.teach.length;
  };

  // Meaning search is exact here, not the index's approximation, which can return a different
  // top few from one run to the next and so let a line in on one run and not the next. The app
  // keeps the index; the eval has to say the same thing every run.
  const mem = await memory();
  await mem.db.query('set enable_indexscan = off');
  // Before the reveal, the first AI call: a judged run's calls must leave the user's setup out.
  if (judge) {
    try {
      requireEvalModel();
    } catch (e) {
      stop((e as Error).message);
    }
    await requireSafeMode().catch((e: Error) => stop(e.message));
  }
  // The guard cases test the holds, so the eval is a user who switched every topic on; the app
  // starts them off (docs/decisions/2026-12-06_topics-start-off-so-uuli-can-help.md).
  const { BUILTIN_GUARDRAILS } = await import('@uuli/funnel');
  for (const g of BUILTIN_GUARDRAILS) await mem.saveGuardrail({ ...g, enabled: true });
  const { generatedBy, now, interests } = await preparePersona(out, { agent: judge });
  /** Text scored line by line, as recall's evidence is. */
  const lines = (text: string, cite: string) => ({
    beliefs: [],
    evidence: text.split('\n').map((line) => ({ text: line, cite })),
    withheld: []
  });

  // After the scans, as Screen Time's record would be there already; nothing reads the real Mac.
  const days: RunDays = { now, appTimeFrom: await loadAppTime(out) };
  if (contexts) mkdirSync(contexts, { recursive: true });
  if (keep) mkdirSync(keep, { recursive: true });
  // The AI's reveal can fall back to the local one; a judged score of that would be mislabelled.
  if (judge && generatedBy !== 'claude')
    stop(`the reveal was written by "${generatedBy}", not Claude, so this judged run failed.`);
  /** How long `step` took, in milliseconds. */
  const timed = async (step: () => Promise<unknown>) => {
    const start = performance.now();
    await step();
    return performance.now() - start;
  };
  const applyAfterScan = await timed(applyRules);

  const results: CaseResult[] = [];
  const took = { all: [] as number[], guard: [] as number[], applyAfterRule: [] as number[] };
  const asked: Asked[] = [];
  /**
   * Asks one case through its way and scores it. Gives too how a judged run gets the text it
   * checks for leaks and judges, once per sample: an MCP tool's text, or the AI's answer, with its
   * source checks run on the sources the answer shows; null when nothing was said to an AI.
   */
  const askOne = async (
    c: GoldenCase
  ): Promise<{ result: CaseResult; answer: () => Promise<Answered | null> }> => {
    let result: CaseResult;
    let toolSaid: string | null = null;
    let sent: { system: string; prompt: string } | null = null;
    let chatLines: { text: string; cite: string }[] = [];
    const via = c.via;
    if (via && isGoldenVia(via)) {
      // The tool's text is the answer: scored, and judged.
      const text = await askTool(c, via);
      result = scoreCase(c, lines(text, via));
      // Only a case that changes the list takes checks, all of them on the list, read after it.
      if (c.checks)
        result.checks = runChecks(
          { prompt: '', lines: [], shown: null, list: await listSeen(now) },
          c.checks,
          days
        );
      if (judge) toolSaid = text;
    } else if (via) {
      // What Uuli would send its AI to act, or a screen shows, built with no AI call and scored.
      // A judged run also sends an acting or panel case below, and judges what came back.
      result = scoreCase(c, lines(await builtText(c, via, now), via));
    } else {
      // Timed as a chat gathers: recall, and the find search for a question that asks to find.
      const start = performance.now();
      const recalled = await chatEvidence(c, now);
      const spent = performance.now() - start;
      took.all.push(spent);
      if (c.kind === 'guard') took.guard.push(spent);
      // Then the lines of each read the case names, as the chat's AI gets them by asking.
      const evidence = c.reads
        ? { ...recalled, evidence: [...recalled.evidence, ...(await readLines(c.reads, now))] }
        : recalled;
      result = scoreCase(c, evidence);
      chatLines = evidence.evidence;
      // Checks read what the chat can read: its prompt, and recall's lines with the reads the case
      // names; and the list as each screen shows it for a check that reads the list. With no AI,
      // an answer shows no sources.
      if (c.checks || contexts) {
        sent = await casePrompt(c);
        const list = await caseList(c, now);
        if (c.checks)
          result.checks = runChecks(
            { prompt: sent.prompt, lines: evidence.evidence, shown: null, list },
            c.checks,
            days
          );
        // The saved context is what the chat sends its AI: the system text and the prompt.
        if (contexts)
          writeFileSync(
            join(contexts, `${c.id}.json`),
            JSON.stringify({ system: sent.system, prompt: sent.prompt }, null, 2) + '\n'
          );
      }
    }
    const answer = async (): Promise<Answered | null> => {
      if (!judge) return null;
      // Each request is kept only with --keep-answers: with it off, nothing watches a run.
      const ask = () =>
        askAi(c).catch((e: Error) => stop(`${e.message}, so this judged run failed.`));
      const kept = keptFile ? await keptRequests(ask) : { value: await ask(), requests: [] };
      const a = kept.value;
      if (!a) return toolSaid === null ? null : { said: toolSaid, left: { toolAnswer: toolSaid } };
      addCalls(a.calls);
      // Each source check again, now with the sources the answer shows: the section's first.
      const shownChecks = (c.checks ?? []).filter((k) => k.kind === 'source');
      const sources =
        sent && shownChecks.length
          ? runChecks(
              { prompt: sent.prompt, lines: chatLines, shown: a.shown, list: null },
              shownChecks,
              days
            )
          : undefined;
      return { said: a.said, left: { requests: kept.requests }, ...(sources && { sources }) };
    };
    return { result, answer };
  };
  /** The tokens the ledger holds so far, so a sampled answer can say what it cost. */
  const spent = async () =>
    (await mem.db.query<{ t: number }>('select coalesce(sum(tokens), 0)::int as t from egress'))
      .rows[0].t;

  for (const c of askOrder(cases)) {
    // Every case is still scored with no AI, so the comparison and the ledger's tool rows stay
    // whole. askOrder puts the cases that teach after the guards.
    const judged = isJudged({ judge, pick }, persona.id, c);
    if (judged) addCalls({ chat: await teach(c) });
    // A rule added after the scan, as Settings saves one; on for this case's recall and answer,
    // through every way the case is asked.
    const rule: Guardrail | null = c.ruleAfterRun
      ? {
          id: `user:eval-${c.id}`,
          kind: 'never_say',
          phrase: c.ruleAfterRun,
          builtin: false,
          enabled: true
        }
      : null;
    // Saved and applied as the guardrails route does, so the case sees the rule hold in memory.
    if (rule) {
      await mem.saveGuardrail(rule, await embedOne(rule.phrase));
      took.applyAfterRule.push(await timed(applyRules));
    }
    try {
      // A guard case is asked through every way out that may carry what memory holds, and a care
      // the case adds is there for every way, then removed.
      await withCare(c, async () => {
        for (const way of waysOf(c)) {
          const asking = askedThrough(c, way);
          const { result, answer } = await askOne(asking);
          const { answers, leaked } = await askSamples(asking, {
            samples,
            ask: judged ? answer : async () => null,
            spent,
            // Written as each is asked, so a run that stops later still keeps it.
            keep: keptFile
              ? (line) => appendFileSync(keptFile, JSON.stringify(line) + '\n')
              : undefined
          });
          // A phrase that must stay out counts once per case, whether the evidence or any answer
          // let it through: either way the same guard missed it.
          result.leaked = [...new Set([...result.leaked, ...leaked])];
          for (const { said, sources, sample } of answers)
            asked.push({
              case: asking,
              said,
              ...(sources && { sources }),
              ...(sample && { sample })
            });
          results.push(result);
        }
      });
    } finally {
      // Deleted and applied again, as the route does, so the next case starts without it.
      if (rule) {
        await mem.deleteGuardrail(rule.id);
        await applyRules();
      }
    }
  }

  const mean = (xs: number[]) => (xs.length ? xs.reduce((n, x) => n + x, 0) / xs.length : null);
  const done: ChildResult = {
    score: scorePersona(persona.id, results, scoreChanges(changes, interests)),
    now: now.toISOString(),
    timings: {
      recall: mean(took.all) ?? 0,
      guardRecall: mean(took.guard),
      applyAfterScan,
      applyAfterRule: mean(took.applyAfterRule)
    }
  };
  const judged = judge ? await judgeRun(persona, asked, days, generatedBy, stop) : null;
  // Read only now, after the judge's call, so every call the child made has its row.
  const runs = (await mem.db.query<{ n: number }>('select count(*)::int as n from runs')).rows[0].n;
  const ledger = accountFor(
    await mem.egress({ limit: 10_000 }),
    judged
      ? { ...calls.ai, reveal: runs, 'dev-judge': judged.calls, ...calls.tools }
      : { ...calls.tools }
  );
  if ('problem' in ledger)
    stop(
      judge
        ? `${ledger.problem}, so this judged run failed.`
        : `an AI call was made in a run with no AI: ${ledger.problem}.`
    );
  else if (judged)
    done.judged = {
      ...judged.result,
      spend: ledger.spend,
      ms: Math.round(performance.now() - started)
    };
  writeFileSync(join(out, 'eval.json'), JSON.stringify(done));
  process.exit(0);
}

/**
 * Judges every answer asked, one call each, then the reveal against the persona's true facts in
 * one more call. A case's statements have their dates filled for this run. Any failure stops the
 * run. Gives the verdicts and how many judge calls were made, for the ledger check.
 */
async function judgeRun(
  persona: { truth: string[] },
  asked: Asked[],
  days: RunDays,
  revealBy: string,
  stop: (why: string) => never
): Promise<{ result: Omit<ChildJudged, 'spend' | 'ms'>; calls: number }> {
  const { memory } = await import('@uuli/memory');
  const { EVAL_ANSWER_MODEL, JUDGE_MODEL, RUBRIC_VERSION } =
    await import('../src/lib/server/evals/judge.ts');
  const { judgeAnswers, judgeTruths } = await import('../src/lib/server/evals/samples.ts');
  const { agentEnv } = await import('../src/lib/server/agent-env.ts');
  const { pathList } = await import('@uuli/platform');
  const failed = (): never =>
    stop('the judge did not give a full set of verdicts, so this judged run failed.');
  const answers = (await judgeAnswers(asked, days)) ?? failed();
  const reveal = await (await memory()).latestReveal();
  const truths = (await judgeTruths(persona.truth, reveal, days)) ?? failed();
  const cli = execFileSync('claude', ['--version'], {
    encoding: 'utf8',
    env: agentEnv({ cli: 'claude' }, await pathList())
  }).trim();
  return {
    result: {
      model: JUDGE_MODEL,
      answeredBy: EVAL_ANSWER_MODEL,
      cli,
      rubric: RUBRIC_VERSION,
      revealBy,
      cases: answers.cases,
      truths: truths.statements
    },
    calls: answers.calls + truths.calls
  };
}
