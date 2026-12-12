// What "Your voice" keeps in memory's settings, in two parts:
//   writing-choice: the switch, the user's corrections, guide edits and "Not like me" notes.
//     Kept on a dev reset.
//   writing-state: corpus cursors, the style profile and the AI's guide. Cleared on reset and
//     when the switch goes off, with the processor's cursor and the floor (`sources/floors.ts`).
import { memory } from '@uuli/memory';
import { inLogTurn, resetProcessor } from '../processors/run.ts';
import { dropWritingFloor } from '../sources/floors.ts';
import type { Register } from './register.ts';
import type { StyleProfile } from './style.ts';

export interface Correction {
  id: string;
  at: string;
  /** 'me': "that's me", keep doing it. 'never': never say or do this. 'note': anything else. */
  kind: 'me' | 'never' | 'note';
  text: string;
  register?: Register;
}

export interface Feedback {
  id: string;
  at: string;
  /** What was wrong with the draft, in the user's words. */
  what: string;
  request?: string;
  /** The start of the draft they meant. */
  draft?: string;
  register?: Register;
}

export interface WritingChoice {
  /** "Let my AI study how I write". Off by default. */
  study: boolean;
  corrections: Correction[];
  /** The user's own words for a register's guide (or 'overall'): these replace the AI's. */
  edits: Partial<Record<Register | 'overall', string>>;
  feedback: Feedback[];
}

export interface RegisterGuide {
  register: Register;
  /** Three to six short lines on how they write in this register. */
  guide: string;
  dos: string[];
  donts: string[];
}

export interface VoiceGuide {
  at: string;
  overall: string;
  registers: RegisterGuide[];
  /** How many of their pieces the AI saw, by register. */
  sample: Partial<Record<Register, number>>;
  tokens?: number;
}

export interface WritingState {
  refreshedAt?: string;
  commitsSince?: string;
  /** The user's files read so far: path to fingerprint and kind. */
  files: Record<string, { fp: string; kind: 'document' | 'video' }>;
  profile?: StyleProfile;
  guide?: VoiceGuide;
  /** The last refresh, for the API and the log: counts only. */
  last?: {
    read: number;
    kept: number;
    secret: number;
    rule: number;
    ms: number;
  };
  /** Set while a refresh or the guide is being written. */
  working?: 'reading' | 'guide' | null;
}

const CHOICE: WritingChoice = { study: false, corrections: [], edits: {}, feedback: [] };
const STATE: WritingState = { files: {} };

/** The writing processor's id, here so Forget resets its cursor without importing the corpus. */
export const WRITING_PROCESSOR = 'uuli.writing';

export async function writingChoice(): Promise<WritingChoice> {
  const c = await (await memory()).getSetting<Partial<WritingChoice>>('writing-choice');
  return { ...CHOICE, ...(c ?? {}), edits: { ...(c?.edits ?? {}) } };
}

/**
 * Every write of the choice (this and the three below) is one statement that changes only its own
 * part, so two at once both stay. A read-then-save of the whole could undo the switch going off.
 */
export async function saveChoice(fields: Partial<WritingChoice>): Promise<void> {
  await (await memory()).mergeSetting('writing-choice', fields);
}

/** Adds one correction or "Not like me" note to the end of its list, keeping the last `keep`. */
export async function appendChoice<F extends 'corrections' | 'feedback'>(
  field: F,
  item: WritingChoice[F][number],
  keep: number
): Promise<void> {
  await (await memory()).mergeSetting('writing-choice', {}, { field, append: [item], keep });
}

/** Takes the correction or "Not like me" note with this id out of its list. */
export async function removeChoice(id: string): Promise<void> {
  await (
    await memory()
  ).mergeSetting('writing-choice', {}, { fields: ['corrections', 'feedback'], removeId: id });
}

/** Saves the user's own words for one part of the guide; null clears that part. */
export async function editChoice(
  part: keyof WritingChoice['edits'],
  text: string | null
): Promise<void> {
  await (
    await memory()
  ).mergeSetting('writing-choice', {}, { field: 'edits', set: { [part]: text } });
}

export async function writingState(): Promise<WritingState> {
  const s = await (await memory()).getSetting<Partial<WritingState>>('writing-state');
  return {
    ...STATE,
    ...(s ?? {}),
    files: { ...(s?.files ?? {}) }
  };
}

export async function saveState(s: WritingState): Promise<void> {
  await (await memory()).setSetting('writing-state', s);
}

// The turn lives on globalThis, so a development reload of this module still runs one at a time.
const g = globalThis as unknown as { uuliWritingTurn?: Promise<unknown> };

/**
 * Runs `job` after every refresh, Forget, guide save and switch-off queued before it, whatever
 * their outcome, so none saves over another. None calls another; a job may take the log's turn
 * inside this one, never the other way round.
 */
export function inWritingTurn<T>(job: () => Promise<T>): Promise<T> {
  const next = (g.uuliWritingTurn ?? Promise.resolve()).then(job, job);
  // The turn only orders calls; each caller gets its own call's failure.
  g.uuliWritingTurn = next.catch(() => {});
  return next;
}

/**
 * Forgets what the study gathered: corpus, state, processor cursor, writing floor. In the writing
 * turn, so work under way finishes first and goes too; the corpus and floor also in the log's
 * turn, where the processor keeps sent lines and the watcher moves floors.
 */
export function forgetState(): Promise<void> {
  return inWritingTurn(async () => {
    const mem = await memory();
    await inLogTurn(async () => {
      await mem.clearWriting();
      await dropWritingFloor();
    });
    await mem.db.query(`delete from settings where key = 'writing-state'`);
    // With no cursor and no floor, the next refresh reads a year of sent lines again.
    await resetProcessor(WRITING_PROCESSOR);
  });
}

export const newId = () => Math.random().toString(36).slice(2, 10);
