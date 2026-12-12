import { readDue } from '@uuli/contract';
import { json } from '@sveltejs/kit';
import { memory } from '@uuli/memory';
import { keepTold } from '#lib/server/you-told.ts';
import { holdUndo } from '#lib/server/undo.ts';
import { remember } from '#lib/server/watch/keepers.ts';
import { addTyped } from '#lib/server/watch/path.ts';

/**
 * "Remember this": from a chat, the overlay in another app, or Your list. Answers
 * `{ ok: true, id, undo }` (the handle `/api/undo` takes back), or `{ ok: false, held }` with the
 * category when the door kept it out. `kind: 'note'` is the person's own choice (Keep as a note):
 * kept as something they told Uuli, in their words, answered with `told: true`. Everything else
 * goes on the list. No word of the text is read to choose.
 * `typed: true` says the person typed the text; anything else counts as not typed. A due comes
 * only as `body.due`, from a button or the picker: no date is read from the words.
 * A line typed in Your list's box goes through the one path in (`addTyped` in `watch/path.ts`):
 * one that is about an item already there changes that item instead, answered with `changed`, the
 * line to show.
 */
export async function POST({ request }) {
  const body = (await request.json()) as {
    text?: string;
    app?: string;
    context?: string;
    due?: string;
    typed?: unknown;
    /** The person chose: a note of what they told Uuli, or (left out) a list item. */
    kind?: 'note' | 'item';
  };
  const text = body.text?.trim();
  if (!text) return json({ ok: false }, { status: 400 });
  const db = (await memory()).db;
  if (body.kind === 'note') {
    const told = await keepTold(text, 'remember', { text, ...(body.app ? { app: body.app } : {}) });
    if ('held' in told) return json({ ok: false, held: told.held });
    // Undo takes away only a line this press made, never one told before.
    const undo = told.fresh ? await holdUndo(db, new Map(), {}, [told.change]) : null;
    return json({ ok: true, id: told.handle, undo, told: true });
  }
  const typed = body.typed === true;
  // Your list's Add box goes through the one path in, as saying it in chat would: the item it is
  // about changes, or a new one is kept in the words as typed, with the date they give
  // (docs/decisions/2026-12-08_one-path-into-your-list.md).
  if (typed && body.app === undefined && body.due === undefined && body.context === undefined)
    return json(await addTyped(text));
  const due =
    body.due === undefined ? undefined : typeof body.due === 'string' ? readDue(body.due) : null;
  if (due === null || due === 'none') return json({ ok: false }, { status: 400 });
  return json(await remember(db, text, { app: body.app, context: body.context, due, typed }));
}
