import { json } from '@sveltejs/kit';
import {
  answerClaim,
  revealAnswers,
  unanswer,
  type LineAnswer
} from '#lib/server/reveal-answers.ts';

/** The latest reveal's lines the user answered: `{ answers: { [observation]: { id, words } } }`. */
export async function GET() {
  return json({ answers: await revealAnswers() });
}

/**
 * An answer to the question a reveal line asks. `{ line, button }` (`yes` or `no`, for a question
 * that expects them) or `{ line, words }` (their own words), by the line's claim id, keeps it as
 * something the user told Uuli, bound to the line by id, answering `{ ok: true, id, words }`, or
 * `{ ok: false, held }` when their own rules keep it out. `{ undo: id }` takes it back. A line that
 * asks nothing, or no such question, or has no claim, answers 404.
 */
export async function POST({ request }) {
  // Each field's type is checked below before it is used.
  const body = (await request.json().catch(() => null)) as {
    line?: unknown;
    button?: unknown;
    words?: unknown;
    undo?: unknown;
  } | null;
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  const undo = text(body?.undo);
  if (undo) return json({ ok: await unanswer(undo) });
  const line = text(body?.line);
  const words = text(body?.words);
  const button = body?.button === 'yes' || body?.button === 'no' ? body.button : undefined;
  const answer: LineAnswer | null = button ? { button } : words ? { words } : null;
  if (!line || !answer) return json({ ok: false, error: 'A line and an answer.' }, { status: 400 });
  const kept = await answerClaim(line, answer);
  if (!kept) return json({ ok: false, error: 'That line asks nothing.' }, { status: 404 });
  if ('held' in kept) return json({ ok: false, held: kept.held });
  return json({ ok: true, ...kept });
}
