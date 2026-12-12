// Getting to know you: short questions Uuli asks while the first run scans, and a few at a time on
// Home afterwards. Each is answered with one tap on a row of five, from "Not me" to "That's me", or
// skipped. The person never sees a type or a score: what comes back is a plain line about how Uuli
// will work with them, shown on What matters.
import { Refused, send } from '#lib/api.ts';

export interface Question {
  id: string;
  text: string;
  /** The words at each end of the row: ["Not me", "That's me"]. */
  ends: [string, string];
}

/** The next question, or null when none is left. `during` the first run there are at most 20. */
export async function nextQuestion(during?: 'run'): Promise<Question | null> {
  try {
    const r = await fetch(`/api/questions${during ? '?during=run' : ''}`);
    return r.ok ? ((await r.json()) as { question: Question | null }).question : null;
  } catch {
    return null;
  }
}

const PATH = '/api/questions';

/**
 * An answer from 1 ("Not me") to 5 ("That's me"), or null to skip. Gives the line the answer
 * formed, when it formed one: "You like things in order. Uuli keeps your list tidy." Throws
 * `Refused` when the core refuses it, and lets fetch's own error through when it cannot be
 * reached, so the question stays and the screen says it did not save.
 */
export async function answerQuestion(id: string, value: number | null): Promise<string | null> {
  const r = await send<{ ok: boolean; formed?: string }>(PATH, 'POST', { id, value });
  // The route answers 200 with ok false for a question it does not know or a value out of range.
  if (!r.ok) throw new Refused(PATH, 200);
  return r.formed ?? null;
}

/** Start over: every answer is taken back, and the lines they formed go with them. */
export async function forgetAnswers(): Promise<boolean> {
  try {
    return (await send<{ ok: boolean }>(PATH, 'POST', { forget: true })).ok;
  } catch {
    // Refused or not reached: false, and What matters says it did not save.
    return false;
  }
}
