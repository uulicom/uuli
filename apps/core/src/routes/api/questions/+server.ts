import { error, json } from '@sveltejs/kit';
import { answer, forgetAnswers, howUuliWorks, nextQuestion } from '#lib/server/knowyou/index.ts';

/**
 * Getting to know you. ?during=run: the next question while the first run scans (at most 20 there).
 * ?how=1: "How Uuli will work with you", the preferences the answers formed.
 */
export async function GET({ url }) {
  if (url.searchParams.has('how')) return json({ how: await howUuliWorks() });
  const during = url.searchParams.get('during') === 'run' ? 'run' : undefined;
  return json(await nextQuestion(new Date(), { during }));
}

/**
 * { id, value: 1..5 } answers; { id, value: null } skips (asked again in 30 days); { forget: true }
 * takes every answer back. An answer returns the preference line it formed, if any.
 */
export async function POST({ request }) {
  const body = (await request.json()) as { id?: unknown; value?: unknown; forget?: unknown };
  if (body.forget === true) {
    await forgetAnswers();
    return json({ ok: true });
  }
  if (typeof body.id !== 'string') error(400, 'id: missing');
  if (body.value !== null && typeof body.value !== 'number') error(400, 'value: 1 to 5, or null');
  return json(await answer(body.id, body.value as number | null));
}
