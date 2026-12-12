// A step of a chat's scam card, put on Your list (`lib/chats/scam-steps.ts`). The step's words are
// taken from the card an answer kept, never from the page: Add sends the words, and only a step a
// kept card holds word for word goes on. It goes through Remember this's own path (`remember`),
// due today, with Undo, and the card keeps the item's id, so after a reload the step shows as on
// the list. What the card shows of an item is read by its id as it stands now.
// Decision: docs/decisions/2026-12-09_the-scam-card-is-the-ais-own-steps.md.
import { dayOf } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { scamStepsIn } from '#lib/chats/scam-steps.ts';
import { CHAT_APP } from './you-told.ts';
import { colsOf } from './watch/item-state.ts';
import { remember } from './watch/keepers.ts';

/** What adding a step answers: the item and its Undo (null when it was already on the list). */
export type StepAdded =
  { ok: true; id: string; undo: string | null; title: string } | { ok: false; held?: string };

/** The newest card still in force that holds this step word for word: its answer and the step. */
async function cardWith(
  text: string
): Promise<{ answer: string; trail: unknown; at: number } | null> {
  const r = await (
    await memory()
  ).db.query<{ id: string; trail: unknown }>(
    `select id, trail from chat_messages
      where role = 'uuli' and trail ? 'scamSteps'
        and not coalesce((trail->'scamSteps'->>'replaced')::boolean, false)
        and exists (select 1 from jsonb_array_elements(trail->'scamSteps'->'steps') s where s->>'text' = $1)
      order by created_at desc limit 1`,
    [text]
  );
  const row = r.rows[0];
  if (!row) return null;
  const at = scamStepsIn(row.trail)?.steps.findIndex((s) => s.text === text) ?? -1;
  return at < 0 ? null : { answer: row.id, trail: row.trail, at };
}

/**
 * Puts one step of a kept card on the list for today, and keeps the item's id on the card. Words
 * no card holds add nothing.
 */
export async function addScamStep(text: unknown, now = new Date()): Promise<StepAdded> {
  if (typeof text !== 'string' || !text.trim()) return { ok: false };
  const card = await cardWith(text);
  if (!card) return { ok: false };
  const db = (await memory()).db;
  const r = await remember(db, text, { app: CHAT_APP, due: { day: dayOf(now) }, typed: true });
  if (!r.ok) return { ok: false, held: r.held };
  await db.query(
    `update chat_messages
        set trail = jsonb_set(trail, array['scamSteps', 'steps', $2::text, 'item'], to_jsonb($3::text))
      where id = $1`,
    [card.answer, String(card.at), r.id]
  );
  return { ok: true, id: r.id, undo: r.undo, title: text };
}

/** Where a card's items stand now, by id: on the list, done, or gone (taken off or put back). */
export type StepItemState = 'open' | 'done' | 'gone';

/** Each item's state now, by id. An id with no item is gone. */
export async function stepItemStates(
  ids: readonly string[]
): Promise<Record<string, StepItemState>> {
  const wanted = [...new Set(ids.filter((id) => typeof id === 'string' && id))].slice(0, 20);
  const cols = wanted.length ? await colsOf(wanted) : new Map();
  return Object.fromEntries(
    wanted.map((id) => {
      const status = cols.get(id)?.status;
      return [
        id,
        status === 'open' || status === 'maybe-changed'
          ? 'open'
          : status === 'done'
            ? 'done'
            : 'gone'
      ];
    })
  );
}
