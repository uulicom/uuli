import { error, json } from '@sveltejs/kit';
import { refreshCares } from '#lib/server/cares/index.ts';
import { restedQuestion } from '#lib/server/lessons/actions.ts';
import { nudgeLine, REST_MS, RHYTHMS, whenLine } from '#lib/server/cares/rhythm.ts';
import {
  addCare,
  answerCare,
  doneCare,
  dueCares,
  restCare,
  setRhythm,
  undoDone,
  levelOf,
  listCares,
  questions,
  removeCare,
  sayItBetter,
  type CareAnswer
} from '#lib/server/cares/store.ts';

/**
 * What matters to you: every care with its level (sure, asking, watching), and the questions to ask
 * now. The full page and the watcher refresh the inferences every 30 minutes. Home's questions
 * and nudges use the last completed read, with answers and due dates checked at request time.
 */
export async function GET({ url }) {
  if (!url.searchParams.has('due') && !url.searchParams.has('questions')) await refreshCares();
  if (url.searchParams.has('due')) {
    const now = new Date();
    return json({ due: (await dueCares(now)).map((c) => ({ ...c, line: nudgeLine(c, now) })) });
  }
  const asks = await questions(new Date(), Number(url.searchParams.get('limit') ?? 3));
  if (url.searchParams.has('questions')) return json({ questions: asks });
  const now = new Date();
  // `when`: when it was last done and when it is due, in words, for a care with a rhythm.
  const cares = (await listCares()).map((c) => ({
    ...c,
    level: levelOf(c),
    when: whenLine(c, now)
  }));
  return json({ cares, questions: asks });
}

const ANSWERS = new Set<CareAnswer>(['yes', 'most', 'no', 'skip', 'reopen']);

/**
 * { id, answer: yes | most | no | skip | reopen }, { id, words } ("Not quite", in your words),
 * { add } (something that matters to you), or { id, remove: true }. A care's rhythm:
 * { id, every } (days between nudges, 0 never, null none), { id, done: true } (answers `done`
 * and `was` for Undo), { id, undone: { done, was } } (Undo of Done), { id, later: true } (Not now).
 */
export async function POST({ request }) {
  const body = (await request.json()) as {
    id?: unknown;
    answer?: unknown;
    words?: unknown;
    add?: unknown;
    remove?: unknown;
    every?: unknown;
    done?: unknown;
    undone?: { done?: unknown; was?: unknown };
    later?: unknown;
  };
  if (typeof body.add === 'string') return json(await addCare(body.add));
  if (typeof body.id !== 'string') error(400, 'id: missing');
  if (body.remove === true) {
    await removeCare(body.id);
    return json({ ok: true });
  }
  if ('every' in body) {
    const every = body.every;
    if (every !== null && !RHYTHMS.includes(every as (typeof RHYTHMS)[number]))
      error(400, `every: one of ${RHYTHMS.join(', ')} or null`);
    return json({ ok: await setRhythm(body.id, every as number | null) });
  }
  if (body.done === true) {
    const now = new Date();
    const was = await doneCare(body.id, now);
    return json(was === undefined ? { ok: false } : { ok: true, done: now.toISOString(), was });
  }
  if (body.undone) {
    const { done, was } = body.undone;
    if (typeof done !== 'string' || (was !== null && typeof was !== 'string'))
      error(400, 'undone: { done, was } expected');
    await undoDone(body.id, done, was);
    return json({ ok: true });
  }
  if (body.later === true)
    return json({ ok: await restCare(body.id, new Date(Date.now() + REST_MS)) });
  if (typeof body.words === 'string') return json(await sayItBetter(body.id, body.words));
  if (typeof body.answer !== 'string' || !ANSWERS.has(body.answer as CareAnswer))
    error(400, 'answer: not one of yes, most, no, skip, reopen');
  const ok = await answerCare(body.id, body.answer as CareAnswer);
  // A second skip rests the question for a month, said back as something Uuli learned (part 5).
  const learned = ok && body.answer === 'skip' ? await restedQuestion(body.id) : null;
  return json({ ok, ...(learned ? { learned } : {}) });
}
