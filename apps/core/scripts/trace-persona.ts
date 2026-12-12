// What the persona scripts share, not part of the app: building one persona on the eval's clock in
// a parent process and running the script's own child on the built folder (`runPersona`, which the
// eval, facts-vs-words and the trace scripts use), and for the trace scripts opening the built
// memory (pointed at by `childHome`), reading the persona file's trace questions, and the trace's
// phrase matching. The child imports the app by literal paths, so every call it makes is
// type-checked against this tree.
import { spawn, type StdioOptions } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RecallPurpose } from '@uuli/contract';
import { onEvalClock, type EvalZone } from '../src/lib/server/evals/clock.ts';
import type { Exit } from '../src/lib/server/gate/types.ts';
import { childHome } from './child-home.ts';

export const PERSONAS = join(import.meta.dirname, '../../../tools/persona-env/personas');
const BUILD = join(PERSONAS, '../build.ts');

/** A phrase that must show, or several that must show on one line. */
export type Need = string | { all: string[] };

/** One trace question, as far as the trace scripts read it. */
export interface TraceCase {
  id: string;
  kind: string;
  ask: string;
  need: Need[];
  /** The chat's earlier lines from the user, oldest first. */
  turns: string[];
  /** What the earlier turns named (a period, a day, a subject): the section report looks for it. */
  carry?: Need[];
}

const isNeed = (n: unknown): n is Need =>
  typeof n === 'string' ||
  (typeof n === 'object' &&
    n !== null &&
    Array.isArray((n as { all?: unknown }).all) &&
    (n as { all: unknown[] }).all.every((p) => typeof p === 'string'));
const isNeeds = (x: unknown): x is Need[] => Array.isArray(x) && x.every(isNeed);
const isLines = (x: unknown): x is string[] =>
  Array.isArray(x) && x.every((t) => typeof t === 'string');

/**
 * A persona file's trace questions, each checked for the fields the trace reads. Throws on the
 * first that is malformed, naming it, so a typo in a persona file fails the run, never a case.
 */
export function readTrace(persona: unknown): TraceCase[] {
  const trace = (persona as { trace?: unknown } | null)?.trace ?? [];
  if (!Array.isArray(trace)) throw new Error('trace is not a list');
  return trace.map((raw: unknown, i) => {
    const q = (raw ?? {}) as Record<string, unknown>;
    const where = `trace[${i}]${typeof q.id === 'string' ? ` (${q.id})` : ''}`;
    if (typeof q.id !== 'string' || typeof q.kind !== 'string' || typeof q.ask !== 'string')
      throw new Error(`${where} needs an id, a kind and an ask`);
    if (!isNeeds(q.need)) throw new Error(`${where}: need is not a list of phrases`);
    if (q.turns !== undefined && !isLines(q.turns))
      throw new Error(`${where}: turns is not a list of lines`);
    if (q.carry !== undefined && !isNeeds(q.carry))
      throw new Error(`${where}: carry is not a list of phrases`);
    return {
      id: q.id,
      kind: q.kind,
      ask: q.ask,
      need: q.need,
      turns: q.turns ?? [],
      ...(q.carry !== undefined && { carry: q.carry })
    };
  });
}

export const needLabel = (n: Need) => (typeof n === 'string' ? n : n.all.join(' + '));
export function has(text: string, n: Need): boolean {
  const t = text.toLowerCase();
  if (typeof n === 'string') return t.includes(n);
  return t.split('\n').some((line) => n.all.every((p) => line.includes(p)));
}

/** The chat history earlier turns make, each answered with a stand-in line. */
export const history = (turns: string[]) =>
  turns.flatMap((text) => [
    { role: 'you' as const, text },
    { role: 'uuli' as const, text: 'Okay, go on.' }
  ]);

/**
 * Builds the persona file `persona` into `work` on the eval's clock in `zone` (UTC unless given),
 * then runs the child under node on the same clock: `child` is its script and arguments. Both run
 * sandboxed unless `sandbox` is false, as for a judged eval, which asks the user's AI. Answers
 * whether both steps exited 0.
 */
export async function runPersona(o: {
  persona: string;
  work: string;
  child: string[];
  zone?: EvalZone;
  sandbox?: boolean;
}): Promise<boolean> {
  // At 22:00 on the weekday the persona's words were written for, so its dates and the app's "now"
  // agree whatever the time of this run.
  const { weekday } = JSON.parse(readFileSync(o.persona, 'utf8')) as { weekday?: number };
  const clock = onEvalClock(process.env, weekday, o.zone ?? 'UTC');
  const env = o.sandbox === false ? clock.env : { ...clock.env, UULI_SANDBOX: '1' };
  const steps: { args: string[]; stdio: StdioOptions }[] = [
    { args: [BUILD, o.persona, o.work], stdio: ['ignore', 'ignore', 'inherit'] },
    { args: o.child, stdio: 'inherit' }
  ];
  for (const { args, stdio } of steps) {
    // Started without waiting, so a caller running several personas at once runs them meanwhile.
    const code = await new Promise<number | null>((done) => {
      spawn(process.execPath, [...clock.args, ...args], { env, stdio })
        .on('error', () => done(null))
        .on('close', (exit) => done(exit));
    });
    if (code !== 0) return false;
  }
  return true;
}

/** What `recalled` asks recall: the trace's form of one exit's recall query. */
export interface RecallAsk {
  question: string;
  /** The exit asking, whose gate the lines pass, as the app's caller for that exit opens it. */
  purpose: RecallPurpose & Exit;
  withText: boolean;
  earlier?: string[];
}

/**
 * Opens a built persona folder in this (child) process: Uuli's two passes on it, its app time
 * loaded and the rules applied, as the eval's child does. Answers the persona file as the build
 * copied it, the run's clock, and `recalled`.
 */
export async function openPersona(work: string) {
  childHome(work);

  const { memory } = await import('@uuli/memory');
  const { preparePersona } = await import('../src/lib/server/evals/persona.ts');
  const { loadAppTime } = await import('../src/lib/server/evals/cases.ts');
  const { applyRules } = await import('../src/lib/server/processors/items.ts');
  const { openGate } = await import('../src/lib/server/gate/index.ts');
  const { recall } = await import('../src/lib/server/recall/index.ts');
  const { recallParts } = await import('../src/lib/server/recall/prompt.ts');

  // Meaning search is exact here, as in the eval: the index's approximation can return a different
  // top few from one run to the next.
  const mem = await memory();
  await mem.db.query('set enable_indexscan = off');
  const { now } = await preparePersona(work, { agent: false });
  await loadAppTime(work);
  await applyRules();

  /**
   * Recall's sections for `r` at `budget`, as prompt text: its parts unnumbered, sealed by the
   * gate of the exit `r.purpose` names, opened for this one call as every caller of recall does.
   */
  const recalled = async (r: RecallAsk, budget: number) => {
    const gate = await openGate(r.purpose);
    const res = await recall(
      { question: r.question, purpose: r.purpose, budget },
      { gate, now: new Date(), withText: r.withText, earlier: r.earlier }
    );
    const sealed = await gate.seal({ system: [], prompt: recallParts(res) });
    return sealed.prompt.text;
  };

  const persona: unknown = JSON.parse(readFileSync(join(work, 'persona.json'), 'utf8'));
  return { persona, now, recalled };
}
