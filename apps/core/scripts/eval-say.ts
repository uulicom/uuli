// The "say it any way" eval: does Uuli make the change a person asks for, however they word it,
// and nothing when they ask for none? Scored on state, never on text. Spends the developer's
// `claude` login: every case is one chat turn through the app's own path, as the user's AI.
//
//   npm run eval:say -w @uuli/core                       # the dev set and a fresh held-out set
//   npm run eval:say -w @uuli/core -- --set dev          # the dev set only (fix agents use this)
//   npm run eval:say -w @uuli/core -- --set held --held 160 [--seed <n>]
//   npm run eval:say -w @uuli/core -- --estimate         # the expected calls and cost, and stop
//   npm run eval:say -w @uuli/core -- --set dev --intents list.move,rules.narrow --limit 10
//   npm run eval:say -w @uuli/core -- --rescore <run folder>
//   npm run eval:say -w @uuli/core -- --make-dev         # write the dev set again (AI writes its words)
//   npm run eval:say -w @uuli/core -- --add-dev tell.restate,neg.tell-agrees [--per 3]
//                                       # add cases of new intents to the dev set, the rest untouched
//   npm run eval:say -w @uuli/core -- --reword-dev neg.mention
//                                       # make those intents' dev cases again from their `about`
//
// Every result goes to ~/.uuli-blind/say/<time>/ (or --out), outside the repo. The held-out set
// is planned from a fresh seed and its words written by the AI for this run only, into that
// folder: a fix agent never reads it (src/lib/server/evals/say/CLAUDE.md). Each case runs in its
// own process with a fresh home and data folder, on the world's pinned clock, its tool endpoint on
// one of ports 4891 to 4894 (or four from UULI_SAY_PORT_BASE), at most four at once (--parallel). A run prints its expected cost
// first and stops scheduling once --max-calls AI calls (400 unless set) were made.
import { fork } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CLOCK_PRELOAD } from '../src/lib/server/evals/clock.ts';
import { planCases, planFor, type SayCase } from '../src/lib/server/evals/say/grid.ts';
import { ALL_INTENTS } from '../src/lib/server/evals/say/intents.ts';
import { BATCH } from '../src/lib/server/evals/say/generate.ts';
import { SAY_NOW, SAY_ZONE, withRuleIds } from '../src/lib/server/evals/say/world.ts';
import {
  report,
  reportText,
  scoreCase,
  type CaseResult
} from '../src/lib/server/evals/say/score.ts';
import type { ChildResult } from '../src/lib/server/evals/say/child.ts';
import { freshSeed, rng } from '../test/property/gen.ts';

const DEV_FILE = join(import.meta.dirname, '../src/lib/server/evals/say/dev-set.json');
const DEV_SEED = 20261208;
const DEV_COUNT = 100;
/**
 * The case ports: 4891 to 4894, or four from `UULI_SAY_PORT_BASE`, so two agents running the
 * harness at once never share a port.
 */
const PORT_BASE = Number(process.env.UULI_SAY_PORT_BASE) || 4891;
const PORTS = [PORT_BASE, PORT_BASE + 1, PORT_BASE + 2, PORT_BASE + 3] as const;
/** The model that answers, as the memory eval pins it; and the one that writes the messages. */
const ANSWER_MODEL = process.env.UULI_EVAL_MODEL || 'unset';
const WRITER_MODEL = ANSWER_MODEL;

/**
 * What a case costs, from the first baseline run (8 Dec 2026): AI calls per case (the chat, its
 * check, now and then an answer asked again) and dollars per case and per batch of written words.
 */
const EST = { callsPerCase: 1.1, usdPerCase: 0.07, usdPerBatch: 0.12 } as const;

interface Args {
  set: ('dev' | 'held')[];
  held: number;
  seed: number;
  maxCalls: number;
  parallel: number;
  estimate: boolean;
  out: string;
  limit: number | null;
  intents: string[] | null;
  rescore: string | null;
  makeDev: boolean;
  heldFrom: string | null;
  addDev: string[] | null;
  rewordDev: string[] | null;
  per: number;
}

function args(argv: string[]): Args {
  const val = (name: string) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const num = (name: string, fallback: number) => {
    const v = val(name);
    if (v === undefined) return fallback;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) throw new Error(`${name} takes a number, not ${v}`);
    return n;
  };
  const set = val('--set');
  const stamp = new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-');
  return {
    set: set === 'dev' ? ['dev'] : set === 'held' ? ['held'] : ['dev', 'held'],
    held: num('--held', 160),
    seed: num('--seed', freshSeed()),
    maxCalls: num('--max-calls', 400),
    parallel: Math.min(4, Math.max(1, num('--parallel', 4))),
    estimate: argv.includes('--estimate'),
    out: val('--out') ?? join(homedir(), '.uuli-blind', 'say', stamp),
    limit: val('--limit') !== undefined ? num('--limit', 0) : null,
    intents: val('--intents')?.split(',').filter(Boolean) ?? null,
    rescore: val('--rescore') ?? null,
    makeDev: argv.includes('--make-dev'),
    /** A run folder whose `held-set.json` is run again, word for word, to compare before and after. */
    heldFrom: val('--held-from') ?? null,
    addDev: val('--add-dev')?.split(',').filter(Boolean) ?? null,
    rewordDev: val('--reword-dev')?.split(',').filter(Boolean) ?? null,
    per: num('--per', 3)
  };
}

/** The intents named, each known, or why not. */
function intentsNamed(ids: string[]) {
  return ids.map((id) => {
    const i = ALL_INTENTS.get(id);
    if (!i) throw new Error(`No intent ${id}`);
    return i;
  });
}

/**
 * Grows the dev set: `--add-dev` adds `--per` cases of each intent named (alone, styles cycling)
 * that has none yet, numbered after the last; `--reword-dev` makes the parts of those intents'
 * cases again from what the intent says now and has their words written again. Every other case
 * keeps its words.
 */
async function growDev(a: Args, spent: { calls: number }): Promise<void> {
  const file = JSON.parse(readFileSync(DEV_FILE, 'utf8')) as { seed: number; cases: SayCase[] };
  let cases = file.cases;
  if (a.rewordDev) {
    const again = new Set(intentsNamed(a.rewordDev).map((i) => i.id));
    cases = cases.map((c) => {
      if (!c.parts.some((p) => again.has(p.intent))) return c;
      const parts = c.parts.map((p) =>
        again.has(p.intent)
          ? ALL_INTENTS.get(p.intent)!.make(rng(DEV_SEED).fork(`reword:${c.id}:${p.intent}`))
          : p
      );
      const rest: SayCase = { ...c, parts };
      delete rest.message;
      delete rest.prior;
      const prior = parts.find((p) => p.prior)?.prior;
      return prior ? { ...rest, prior } : rest;
    });
  }
  if (a.addDev) {
    const have = new Set(cases.flatMap((c) => c.parts.map((p) => p.intent)));
    const fresh = intentsNamed(a.addDev).filter((i) => !have.has(i.id));
    const last = Math.max(0, ...cases.map((c) => Number(c.id.split('-')[1]) || 0));
    cases = [...cases, ...planFor(DEV_SEED + last, fresh, a.per, 'dev', last + 1)];
  }
  const todo = cases.filter((c) => !c.message).length;
  const e = estimate(0, todo);
  console.error(
    `say: writing ${todo} dev messages: about ${e.calls} AI calls, about $${e.usd.toFixed(2)}`
  );
  if (a.estimate) process.exit(0);
  const done = await written(cases, file.seed, a, spent);
  const prettier = await import('prettier');
  const text = JSON.stringify({ seed: file.seed, cases: done });
  const style = (await prettier.resolveConfig(DEV_FILE)) ?? {};
  writeFileSync(DEV_FILE, await prettier.format(text, { ...style, filepath: DEV_FILE }));
  console.error(
    `say: the dev set has ${done.length} cases (${todo} written now), about $${parentCost(a.out).toFixed(2)}`
  );
}

/** Sets this process's own data folder before anything opens memory: never the app's. */
function ownFolder(out: string): void {
  process.env.UULI_HOME = join(out, 'parent');
  process.env.UULI_NO_WATCH = '1';
  process.env.UULI_DB = 'pglite';
  process.env.UULI_APP = '';
  // Its own calls kept as a case's are, so what writing the messages cost can be read back.
  process.env.UULI_SCAN_HOME = join(out, 'parent-home');
  process.env.UULI_AI_DEBUG_DIR = join(out, 'parent-debug');
  for (const dir of [process.env.UULI_HOME, process.env.UULI_SCAN_HOME])
    mkdirSync(dir, { recursive: true });
}

/** What the CLI said this process's own calls cost, from its debug folder. */
function parentCost(out: string): number {
  const dir = join(out, 'parent-debug');
  if (!existsSync(dir)) return 0;
  let sum = 0;
  for (const f of readdirSync(dir).filter((f) => f.endsWith('-exchange.json')))
    sum +=
      (JSON.parse(readFileSync(join(dir, f), 'utf8')) as { costUsd?: number | null }).costUsd ?? 0;
  return sum;
}

/** The AI's words for cases that have none, `--max-calls` counted. */
async function written(cases: SayCase[], seed: number, a: Args, spent: { calls: number }) {
  const { memory } = await import('@uuli/memory');
  const { EVAL_ACCESS } = await import('../src/lib/server/evals/judge.ts');
  await (await memory()).setSetting('access', { sources: {}, folders: [], ...EVAL_ACCESS });
  const { writeMessages } = await import('../src/lib/server/evals/say/generate.ts');
  const r = await writeMessages(cases, seed, {
    parallel: a.parallel,
    model: WRITER_MODEL,
    onCall: () => spent.calls++
  });
  return r.cases;
}

function estimate(cases: number, toWrite: number): { calls: number; usd: number } {
  const batches = Math.ceil(toWrite / BATCH);
  return {
    calls: Math.round(cases * EST.callsPerCase) + batches,
    usd: cases * EST.usdPerCase + batches * EST.usdPerBatch
  };
}

/** Runs one case's process on `port` and gives its result, or why it failed. */
function runOne(c: SayCase, dir: string, port: number): Promise<ChildResult | { error: string }> {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'case.json'), JSON.stringify(c, null, 1));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    UULI_HOME: join(dir, 'uuli'),
    UULI_SCAN_HOME: join(dir, 'home'),
    UULI_NO_WATCH: '1',
    UULI_APP: '',
    UULI_DB: 'pglite',
    PORT: String(port),
    HOST: '127.0.0.1',
    UULI_AI_DEBUG_DIR: join(dir, 'ai-debug'),
    UULI_TIMING_FILE: join(dir, 'timing.jsonl'),
    UULI_CLOCK: SAY_NOW,
    TZ: SAY_ZONE,
    // Started from a Claude Code session, the run carries its markers; a person's Mac would not.
    CLAUDECODE: undefined,
    CLAUDE_CODE_ENTRYPOINT: undefined
  };
  return new Promise((done) => {
    // This same script under this same Node, by its path from the app's folder.
    const child = fork('scripts/eval-say.ts', ['--child', dir, '--port', String(port)], {
      cwd: join(import.meta.dirname, '..'),
      env,
      execArgv: ['--import', CLOCK_PRELOAD],
      stdio: ['ignore', 'ignore', 'pipe', 'ipc']
    });
    let err = '';
    child.stderr?.on('data', (d: Buffer) => {
      err = (err + d.toString()).slice(-4_000);
    });
    child.on('close', (code) => {
      writeFileSync(join(dir, 'stderr.log'), err);
      const file = join(dir, 'result.json');
      if (!existsSync(file)) return done({ error: `exited ${code}: ${err.slice(-400)}` });
      done(JSON.parse(readFileSync(file, 'utf8')) as ChildResult);
    });
  });
}

function scored(c: SayCase, r: ChildResult | { error: string }): CaseResult {
  if (!('before' in r) || r.error)
    return {
      case: c,
      score: { id: c.id, outcome: 'error', misses: [], unasked: [], extra: [] },
      calls: 'calls' in r ? r.calls : 0,
      costUsd: 'costUsd' in r ? r.costUsd : 0,
      ms: 'ms' in r ? r.ms : 0,
      error: r.error
    };
  return {
    case: c,
    score: scoreCase(c, r.before, r.after, r.waited),
    calls: r.calls,
    costUsd: r.costUsd,
    ms: r.ms
  };
}

/** Runs `cases` four at a time and gives each result, stopping once the calls run out. */
async function runAll(cases: SayCase[], out: string, a: Args, spent: { calls: number }) {
  const results: CaseResult[] = [];
  const free = [...PORTS].slice(0, a.parallel);
  let next = 0;
  let stopped = 0;
  const started = Date.now();
  const worker = async () => {
    const port = free.pop()!;
    while (next < cases.length) {
      if (spent.calls >= a.maxCalls) {
        stopped = cases.length - next;
        next = cases.length;
        break;
      }
      const c = cases[next++];
      const r = await runOne(c, join(out, 'cases', c.id), port);
      if ('calls' in r) spent.calls += r.calls;
      const s = scored(c, r);
      results.push(s);
      writeFileSync(
        join(out, 'results.jsonl'),
        results.map((x) => JSON.stringify(x)).join('\n') + '\n'
      );
      const mins = ((Date.now() - started) / 60_000).toFixed(1);
      console.error(
        `say: ${results.length}/${cases.length} ${s.score.outcome}${s.score.unasked.length ? ' (unasked)' : ''} ${c.id} [${spent.calls} calls, ${mins} min]`
      );
    }
  };
  await Promise.all(free.map(() => worker()));
  if (stopped)
    console.error(
      `say: stopped at ${a.maxCalls} AI calls, so ${stopped} cases did not run (--max-calls)`
    );
  return results;
}

function writeReport(out: string, name: string, results: CaseResult[]): string {
  const rep = report(results);
  const text = reportText(name, rep);
  writeFileSync(join(out, `report-${name.split(' ')[0]}.json`), JSON.stringify(rep, null, 1));
  writeFileSync(join(out, `report-${name.split(' ')[0]}.md`), text);
  return text;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.includes('--child')) {
    const dir = argv[argv.indexOf('--child') + 1];
    const port = Number(argv[argv.indexOf('--port') + 1]);
    const { runChild } = await import('../src/lib/server/evals/say/child.ts');
    await runChild(dir, port, ANSWER_MODEL);
    process.exit(0);
  }
  const a = args(argv);

  if (a.rescore) {
    const lines = readFileSync(join(a.rescore, 'results.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean);
    // A run from before the world's rule ids changed is read with the ids of now, its states too.
    const old = lines.map((l) => withRuleIds(JSON.parse(l) as CaseResult));
    const again = old.map((r) => {
      const file = join(a.rescore!, 'cases', r.case.id, 'result.json');
      return existsSync(file)
        ? scored(r.case, withRuleIds(JSON.parse(readFileSync(file, 'utf8')) as ChildResult))
        : r;
    });
    for (const set of ['dev', 'held'] as const) {
      const mine = again.filter((r) => r.case.set === set);
      if (mine.length) console.log(writeReport(a.rescore, `${set} set`, mine));
    }
    return;
  }

  mkdirSync(a.out, { recursive: true, mode: 0o700 });
  ownFolder(a.out);
  const spent = { calls: 0 };

  if (a.addDev || a.rewordDev) {
    await growDev(a, spent);
    process.exit(0);
  }

  if (a.makeDev) {
    const planned = planCases(DEV_SEED, DEV_COUNT, 'dev');
    const e = estimate(0, planned.length);
    console.error(
      `say: writing the dev set's ${planned.length} messages: about ${e.calls} AI calls, about $${e.usd.toFixed(2)}`
    );
    const cases = await written(planned, DEV_SEED, a, spent);
    // Tracked, so written as the repo's formatter writes it.
    const prettier = await import('prettier');
    const text = JSON.stringify({ seed: DEV_SEED, cases });
    const style = (await prettier.resolveConfig(DEV_FILE)) ?? {};
    writeFileSync(DEV_FILE, await prettier.format(text, { ...style, filepath: DEV_FILE }));
    console.error(
      `say: wrote ${cases.length} dev cases to ${DEV_FILE}, about $${parentCost(a.out).toFixed(2)}`
    );
    process.exit(0);
  }

  const pick = (cases: SayCase[]) => {
    const kept = a.intents
      ? cases.filter((c) => c.parts.some((p) => a.intents!.includes(p.intent)))
      : cases;
    return a.limit !== null ? kept.slice(0, a.limit) : kept;
  };
  const dev = a.set.includes('dev')
    ? pick((JSON.parse(readFileSync(DEV_FILE, 'utf8')) as { cases: SayCase[] }).cases)
    : [];
  // A set planned before the world's rule ids changed names the old ones: read with the ids of
  // now, its messages word for word.
  const heldAgain = a.heldFrom
    ? pick(
        withRuleIds(
          JSON.parse(readFileSync(join(a.heldFrom, 'held-set.json'), 'utf8')) as {
            cases: SayCase[];
          }
        ).cases
      )
    : null;
  const heldPlanned =
    heldAgain ?? (a.set.includes('held') ? pick(planCases(a.seed, a.held, 'held')) : []);
  const e = estimate(dev.length + heldPlanned.length, heldPlanned.length);
  console.error(
    `say: ${dev.length} dev cases and ${heldPlanned.length} held-out cases (seed ${a.seed}). Expected: about ${e.calls} AI calls and about $${e.usd.toFixed(2)} API-equivalent ($${(e.usd * 0.6).toFixed(2)} to $${(e.usd * 1.8).toFixed(2)}). Stops at ${a.maxCalls} calls. Results: ${a.out}`
  );
  if (a.estimate) process.exit(0);

  const { requireEvalModel, requireSafeMode } = await import('../src/lib/server/evals/judge.ts');
  requireEvalModel();
  await requireSafeMode();
  const held =
    heldAgain ?? (heldPlanned.length ? await written(heldPlanned, a.seed, a, spent) : []);
  if (held.length)
    writeFileSync(
      join(a.out, 'held-set.json'),
      JSON.stringify({ seed: a.seed, cases: held }, null, 1)
    );
  writeFileSync(
    join(a.out, 'run.json'),
    JSON.stringify(
      {
        at: new Date().toISOString(),
        seed: a.seed,
        sets: a.set,
        dev: dev.length,
        held: held.length,
        maxCalls: a.maxCalls,
        answerModel: ANSWER_MODEL,
        writerModel: WRITER_MODEL
      },
      null,
      1
    )
  );
  const results = await runAll([...dev, ...held], a.out, a, spent);
  for (const set of ['dev', 'held'] as const) {
    const mine = results.filter((r) => r.case.set === set);
    if (mine.length) console.log(writeReport(a.out, `${set} set`, mine));
  }
  const cases = results.reduce((sum, r) => sum + r.costUsd, 0);
  const writing = parentCost(a.out);
  const cost = { cases, writing, all: cases + writing, calls: spent.calls };
  writeFileSync(join(a.out, 'cost.json'), JSON.stringify(cost, null, 1));
  console.error(
    `say: ${spent.calls} AI calls in all, about $${cost.all.toFixed(2)} API-equivalent ($${cases.toFixed(2)} for the cases, $${writing.toFixed(2)} to write the messages). Results: ${a.out}`
  );
  process.exit(0);
}

await main();
