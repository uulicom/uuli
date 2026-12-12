import { json } from '@sveltejs/kit';
import { memory } from '@uuli/memory';
import { WAVE_OFF } from '#lib/keepers/types.ts';
import { rerunAbilities } from '#lib/server/abilities/run.ts';
import { acceptAiChange, aiChanges, undoAiChange } from '#lib/server/mcp-writes.ts';
import { mattersMore } from '#lib/server/lessons/actions.ts';
import { editKeeper } from '#lib/server/watch/edit.ts';
import { listRows } from '#lib/server/truth/list.ts';
import { ACTIONS, answer, editTask, type Action } from '#lib/server/watch/keepers.ts';
import { joinItems } from '#lib/server/watch/path.ts';

/**
 * What Uuli is keeping for you, as the truth layer has each item now (`truth/list.ts`): status,
 * due, who does it and the user's summary come from settling, and `asks` holds each slot left open
 * with its sides. Each row's `subject` is its `item:<id>`.
 * ?status=open (default) | all | done | ai (what your AI changed)
 */
export async function GET({ url }) {
  const status = url.searchParams.get('status') ?? 'open';
  if (status === 'ai') return json({ keepers: await aiChanges() });
  return json({
    keepers: await listRows({ status: status === 'all' || status === 'done' ? status : 'open' })
  });
}

/**
 * { id, action, due?, text?, reason?, into? }: one of `answer`'s actions, `say` with the user's
 * words, `undo-ai`, `keep-ai`, or `join` (the Add box's "Same as …? Join", `id` joining `into`). `reason` must be from `WAVE_OFF`. Every action reruns the abilities so
 * Home's marks follow at once, and answers `undo` for `/api/undo` (null when nothing changed).
 */
export async function POST({ request }) {
  const body = (await request.json()) as {
    id?: string;
    action?:
      Action | 'edit-task' | 'handoff' | 'say' | 'undo-ai' | 'keep-ai' | 'matters-more' | 'join';
    text?: string;
    /** For `join`: the item already on the list that `id`, just added, joins. */
    into?: string;
    due?: string | null;
    reason?: unknown;
  };
  if (!body.id || !body.action) return json({ ok: false }, { status: 400 });
  const reason = WAVE_OFF.find((w) => w.reason === body.reason)?.reason;
  if (body.reason !== undefined && !reason) return json({ ok: false }, { status: 400 });
  let said: object = { ok: true };
  // "Tell Uuli what changed", in plain words.
  if (body.action === 'edit-task' || body.action === 'handoff') {
    if (typeof body.text !== 'string' || (body.due != null && typeof body.due !== 'string'))
      return json({ ok: false }, { status: 400 });
    const undo = await editTask((await memory()).db, body.id, body.action, body.text, body.due);
    if (!undo) return json({ ok: false }, { status: 409 });
    said = { ok: true, undo };
  } else if (body.action === 'say') said = await editKeeper(body.id, body.text ?? '');
  else if (body.action === 'undo-ai') said = await undoAiChange(body.id);
  else if (body.action === 'matters-more') said = await mattersMore(body.id);
  else if (body.action === 'keep-ai') await acceptAiChange(body.id);
  // "Same as …? Join" under the Add box: the item just added joins the one already listed.
  else if (body.action === 'join') {
    if (!body.into || body.into === body.id) return json({ ok: false }, { status: 400 });
    said = { ok: true, undo: await joinItems(body.into, body.id) };
  } else if (!(ACTIONS as readonly string[]).includes(body.action))
    return json({ ok: false }, { status: 400 });
  else
    said = {
      ok: true,
      undo: await answer((await memory()).db, body.id, body.action as Action, body.due, reason)
    };
  await rerunAbilities();
  return json(said);
}
