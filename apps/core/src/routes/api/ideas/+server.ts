import { error, json } from '@sveltejs/kit';
import type { AsideHow } from '#lib/ideas/types.ts';
import { answerIdea, ideasView, lookForIdeas, unanswerIdea } from '#lib/server/ideas.ts';

/**
 * Uuli's ideas, as Home shows them (docs/decisions/2026-12-10_uuli-suggests-what-it-could-do-next.md).
 * Reading may start a look when the last one is old; the answer says `looking` while one runs.
 */
export async function GET() {
  return json(await ideasView());
}

const ANSWERS: readonly (AsideHow | 'later')[] = ['not-for-me', 'sorted', 'started', 'later'];

/**
 * { again: true }: take a new look now. { id, answer }: the user's answer to one idea, never
 * offered again (Not now: for a week). { id, undo: true }: takes that answer back.
 */
export async function POST({ request }) {
  const body = (await request.json().catch(() => ({}))) as {
    again?: unknown;
    id?: unknown;
    answer?: unknown;
    undo?: unknown;
  };
  if (body.again === true) {
    void lookForIdeas();
    return json(await ideasView());
  }
  if (typeof body.id !== 'string') error(400, 'id: not given');
  if (body.undo === true) return json({ ok: await unanswerIdea(body.id) });
  const answer = ANSWERS.find((a) => a === body.answer);
  if (!answer) error(400, `answer: one of ${ANSWERS.join(', ')}`);
  return json({ ok: await answerIdea(body.id, answer) });
}
