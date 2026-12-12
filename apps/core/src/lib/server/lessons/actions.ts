// The corrections that teach from the screens
// (docs/decisions/2026-11-25_uuli-learns-from-you.md). Each returns the line to show, if any.
import { careChip, listCares } from '../cares/store.ts';
import { orderList } from '../order/index.ts';
import { touches } from '../picture/effects.ts';
import { readPicture } from '../picture/index.ts';
import { listRow } from '../truth/list.ts';
import { learn, orderLesson, type Learned } from './index.ts';

/** Where an item stands in the order, 0 first, or null when the order does not list it. */
async function rankOf(id: string, now: Date): Promise<number | null> {
  const at = (await orderList(now)).ordered.items.findIndex((p) => p.id === id);
  return at === -1 ? null : at;
}

/**
 * "This matters more": the item's strongest care, else its person, ranks higher from now on.
 * `moved` says whether the item really moved up, so the screen never claims it did when it did not.
 */
export async function mattersMore(
  id: string,
  now = new Date()
): Promise<{ ok: false } | { ok: true; moved: boolean; learned?: Learned }> {
  const k = await listRow(id);
  if (!k) return { ok: false };
  // Read from the picture now, so a care the user just said yes to counts at once.
  const touched = new Set(touches(k, await readPicture()));
  const cares = (await listCares())
    .filter((c) => touched.has(c.id) && !c.who)
    .sort(
      (a, b) =>
        Number(b.status !== 'inferred') - Number(a.status !== 'inferred') || b.score - a.score
    );
  const care = cares[0] ? { id: cares[0].id, label: careChip(cares[0]) } : null;
  const input = orderLesson(k.who, care);
  if (!input) return { ok: true, moved: false };
  const before = await rankOf(id, now);
  const lesson = await learn(input, now);
  const after = await rankOf(id, now);
  return {
    ok: true,
    moved: before !== null && after !== null && after < before,
    ...(lesson ? { learned: { id: lesson.id, text: lesson.text } } : {})
  };
}

/** A question skipped twice: no more questions about it for a month, said back as a lesson. */
export async function restedQuestion(careId: string, now = new Date()): Promise<Learned | null> {
  const c = (await listCares()).find((x) => x.id === careId);
  if (!c || c.skips < 2) return null;
  const lesson = await learn(
    {
      kind: 'question',
      key: `question:${careId}`,
      text: `No more questions about "${careChip(c)}" for a month`,
      why: 'You skipped it twice.',
      effect: { care: careId }
    },
    now
  );
  return lesson ? { id: lesson.id, text: lesson.text } : null;
}
