import { json } from '@sveltejs/kit';
import type { LineStatus } from '@uuli/contract';
import {
  confirmLearned,
  editTold,
  learnedList,
  learningMode,
  removeTold,
  setLearning,
  unconfirmLearned,
  undoLearned
} from '#lib/server/learned.ts';

const NOT_LEARNED = 'Only a line Uuli learned from a chat can be confirmed.';
/**
 * What Undo on That's me may put a line back to: any status but confirmed. A record over every
 * other status, so a new status fails the type check until it is named here.
 */
const UNDONE_TO = { heard: true, corrected: true, ended: true } satisfies Record<
  Exclude<LineStatus, 'confirmed'>,
  true
>;
const undoneTo = (was: string): was is keyof typeof UNDONE_TO => Object.hasOwn(UNDONE_TO, was);

/** Whether Uuli learns from chats, and what the user told it: What you told Uuli, on What matters. */
export async function GET() {
  const mode = await learningMode();
  return json({ mode, on: mode === 'automatic', rows: await learnedList() });
}

/**
 * `{ action: 'switch', on, removeAll? }` turns learning on or off, and with `removeAll` takes
 * every learned line; `{ action: 'confirm', id }` is "That's me" on a learned line, answering
 * what the line was; `{ action: 'unconfirm', id, was }` is its Undo, putting a line marked That's
 * me back to `was`, and answers 409 when the line is not marked That's me;
 * `{ action: 'remove', ids }` is Remove; `{ action: 'edit', id, words }` keeps the new words as
 * the user's own in place of the line, and answers 422 when their own rules keep them out;
 * `{ action: 'undo', events }` is Undo on a chat's
 * "Learned", taking back only that turn's `learned` events. Bad input answers 400; an id that names
 * no line, or no `learned` event, answers 404.
 */
export async function POST({ request }) {
  // Each field's type is checked below before it is used.
  const body = (await request.json().catch(() => null)) as {
    action?: unknown;
    on?: unknown;
    ask?: unknown;
    removeAll?: unknown;
    id?: unknown;
    ids?: unknown;
    events?: unknown;
    was?: unknown;
    words?: unknown;
  } | null;
  const bad = (error: string) => json({ ok: false, error }, { status: 400 });
  const missing = json({ ok: false, error: 'Nothing you told Uuli has that id.' }, { status: 404 });

  if (body?.action === 'switch') {
    if (typeof body.on !== 'boolean') return bad('On must be true or false.');
    if (body.removeAll !== undefined && typeof body.removeAll !== 'boolean')
      return bad('Remove all must be true or false.');
    if (body.ask !== undefined && (typeof body.ask !== 'boolean' || (body.ask && body.on)))
      return bad('Choose one learning mode.');
    await setLearning({ on: body.on, ask: body.ask === true, removeAll: body.removeAll === true });
    return json({ ok: true });
  }
  if (body?.action === 'confirm') {
    if (typeof body.id !== 'string' || !body.id) return bad('Confirm needs an id.');
    const r = await confirmLearned(body.id);
    if (r.status === 'missing') return missing;
    if (r.status === 'not-learned') return bad(NOT_LEARNED);
    return json({ ok: true, was: r.was });
  }
  if (body?.action === 'unconfirm') {
    if (typeof body.id !== 'string' || !body.id) return bad('Taking back needs an id.');
    if (typeof body.was !== 'string' || !undoneTo(body.was))
      return bad('Taking back needs what the line was.');
    const r = await unconfirmLearned(body.id);
    if (r === 'missing') return missing;
    if (r === 'not-learned') return bad(NOT_LEARNED);
    if (r === 'not-confirmed')
      return json({ ok: false, error: "The line is not marked That's me." }, { status: 409 });
    return json({ ok: true });
  }
  if (body?.action === 'remove') {
    const ids = body.ids;
    if (!Array.isArray(ids) || !ids.length || ids.some((id) => typeof id !== 'string' || !id))
      return bad('Remove needs a list of ids.');
    const r = await removeTold(ids as string[]);
    if (r === 'missing') return missing;
    if (r === 'not-told') return bad('Only what you told Uuli can be removed here.');
    return json({ ok: true });
  }
  if (body?.action === 'edit') {
    if (typeof body.id !== 'string' || !body.id) return bad('Edit needs an id.');
    if (typeof body.words !== 'string' || !body.words.trim()) return bad('Edit needs the words.');
    const r = await editTold(body.id, body.words);
    if (r === 'missing') return missing;
    if (r === 'not-told') return bad('Only what you told Uuli can be edited here.');
    if (r === 'held')
      return json({ ok: false, error: 'Your own rules keep those words out.' }, { status: 422 });
    return json({ ok: true });
  }
  if (body?.action === 'undo') {
    const events = body.events;
    if (
      !Array.isArray(events) ||
      !events.length ||
      events.some((id) => typeof id !== 'string' || !id)
    )
      return bad('Undo needs a list of event ids.');
    if ((await undoLearned(events as string[])) === 'missing')
      return json({ ok: false, error: 'No learned line has that event.' }, { status: 404 });
    return json({ ok: true });
  }
  return bad('Not an action Uuli knows.');
}
