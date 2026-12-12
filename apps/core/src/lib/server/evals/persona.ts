// Uuli's first run on an invented persona (tools/persona-env/build.ts) at two moments, months
// apart, so a run sees what changed. Each is a scan with its reveal, the watcher's catch-up and one
// more sweep. Set UULI_HOME, UULI_SCAN_HOME and UULI_NO_WATCH=1 before importing, or the run
// reads and writes this Mac's own folders.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  addDays,
  dayOf,
  startOfDay,
  type AccessChoice,
  type Claim,
  type Day,
  type LineStatus
} from '@uuli/contract';
import { memory } from '@uuli/memory';
import { startRun } from '../pipeline.ts';
import { ended, standing } from '../truth/now.ts';
import { setWatch, sweepNow } from '../watch/sweep.ts';
import { saveChoice } from '../writing/state.ts';
import { studyNow } from '../writing/study.ts';
import { evalWallClock } from './clock.ts';
import { EVAL_ACCESS } from './judge.ts';

/** How far back the first pass runs: far enough that a since-dropped interest was still live. */
const FIRST_PASS_DAYS_BACK = 120;

/** An interest Uuli holds about the persona, and its status after each pass (null: not held). */
export interface PassInterest {
  id: string;
  statement: string;
  afterPass1: LineStatus | null;
  afterPass2: LineStatus | null;
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** `day` at the eval's time of day, after every persona line, on this process's clock. */
function atEvalTime(day: Day): Date {
  // The pin's hour on its own wall clock, not this process's (far zones would read 11:00 or 12:00).
  const { hour, minute } = evalWallClock();
  const at = startOfDay(day);
  at.setHours(hour, minute);
  return at;
}

/**
 * When each pass runs: `now` is the built day at the eval's time of day, `first` the same time
 * `FIRST_PASS_DAYS_BACK` calendar days before. Taken from the built `today`, never the clock,
 * because the voice run builds on the real clock.
 */
export function passMoments(out: string): { first: Date; now: Date } {
  const { today } = JSON.parse(readFileSync(join(out, 'persona.json'), 'utf8')) as {
    today: string;
  };
  const built = new Date(today);
  if (Number.isNaN(built.getTime()))
    throw new Error(`persona.json has no built day: ${String(today)}`);
  const day = dayOf(built);
  return { first: atEvalTime(addDays(day, -FIRST_PASS_DAYS_BACK)), now: atEvalTime(day) };
}

/** One scan and day at `now`. Returns who wrote the reveal. */
async function pass(access: AccessChoice, now: Date): Promise<string> {
  const run = startRun(access, { now });
  while (!run.done) await pause(100);
  const failed = run.events.find((e) => e.type === 'error');
  if (failed) throw new Error(`The scan failed: ${failed.message}`);
  const revealed = run.events.find((e) => e.type === 'reveal');
  if (!revealed) throw new Error('The scan ended without a reveal.');

  // Turning the watcher on starts the catch-up sweep, flagged running before setWatch returns, so
  // waiting on the flag cannot miss it. `now` keeps it off the real clock.
  await setWatch('on', undefined, { now });
  const watch = globalThis as unknown as { uuliWatch?: { running?: boolean } };
  while (watch.uuliWatch?.running) await pause(100);
  // The catch-up's result is not returned; this sweep repeats any failure and is null if it fails.
  if (!(await sweepNow({ now }))) throw new Error('The watcher could not sweep the persona.');
  return revealed.reveal.generatedBy;
}

/**
 * Each interest Uuli holds, as the truth layer holds it, by the id its topic claim was formed under:
 * heard while it stands, ended once it stopped.
 */
async function interests(): Promise<Map<string, { statement: string; status: LineStatus }>> {
  const q = { sources: ['uuli.topics'], slots: [null] };
  const id = (c: Claim) => c.handle ?? c.id;
  const out = new Map<string, { statement: string; status: LineStatus }>();
  for (const c of await standing(q)) out.set(id(c), { statement: c.text, status: 'heard' });
  for (const c of await ended(q)) out.set(id(c), { statement: c.text, status: 'ended' });
  return out;
}

/**
 * The access the eval child sets: the persona's own, and with `agent` the pinned answering model
 * with the user's own setup left out, so a run never depends on the developer's CLI setup.
 */
export function childAccess(built: AccessChoice, opts: { agent: boolean }): AccessChoice {
  return opts.agent ? { ...built, ...EVAL_ACCESS } : built;
}

/**
 * "Let my AI study how I write", as the built persona.json says (`study`). Off when it says
 * nothing: the memory eval never sets it, and a blind run sets it on (`tools/blind/run.ts`).
 */
function studies(out: string): boolean {
  const { study } = JSON.parse(readFileSync(join(out, 'persona.json'), 'utf8')) as {
    study?: unknown;
  };
  return study === true;
}

/**
 * Prepares the persona in two passes (see the header). With `agent` the reveal is the AI's, but it
 * may fall back to the local one: `generatedBy` says which, so a caller can refuse the fallback.
 * With `now`, the second pass runs then and the first `FIRST_PASS_DAYS_BACK` days before it.
 * With `study` in persona.json, the switch is on before the first pass, so the scan keeps the
 * person's sent lines, and their writing is studied after the second, as turning it on in Settings
 * does (with `agent`, their AI writes the guide). Throws when a run or a sweep fails.
 */
export async function preparePersona(
  out: string,
  opts: { agent: boolean; now?: Date }
): Promise<{ generatedBy: string; now: Date; interests: PassInterest[] }> {
  const built = JSON.parse(readFileSync(join(out, 'access.json'), 'utf8')) as AccessChoice;
  const access = childAccess(built, opts);
  const mem = await memory();
  await mem.setSetting('access', access);
  const study = studies(out);
  if (study) await saveChoice({ study: true });

  // A blind run gives the real time, so the app it opens next is on the same day.
  const { first: firstAt, now } = opts.now
    ? { first: new Date(opts.now.getTime() - FIRST_PASS_DAYS_BACK * 86_400_000), now: opts.now }
    : passMoments(out);
  await pass(access, firstAt);
  const first = await interests();
  const generatedBy = await pass(access, now);
  const second = await interests();
  if (study) await studyNow();

  // The second pass's wording wins where both passes hold an interest.
  const statements = new Map([...first, ...second].map(([id, b]) => [id, b.statement]));
  const held = [...statements].map(([id, statement]) => ({
    id,
    statement,
    afterPass1: first.get(id)?.status ?? null,
    afterPass2: second.get(id)?.status ?? null
  }));
  return { generatedBy, now, interests: held };
}
