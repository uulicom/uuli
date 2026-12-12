// What the user says is wrong away from a card's own press: "That's wrong" on a chat answer, and on
// a line of what their AI hears. Each binds through the truth layer by id
// (docs/decisions/2026-12-07_one-truth-layer.md); nothing is matched by words.
import { memory } from '@uuli/memory';
import { answerCare, listCares, undoDecline, type CareWas } from './cares/store.ts';
import { judgedOf, openMatcher } from './gate/match.ts';
import type { ModelRef } from './person-model.ts';
import { apply } from './truth/apply.ts';
import {
  chatFix,
  claimById,
  NOT_RIGHT,
  notRight,
  targetOf,
  undoChange,
  type Asking,
  type Target
} from './truth/bind.ts';
import { CANDIDATES_MAX } from './truth/candidates.ts';
import { toldHandle } from './truth/formed.ts';
import { listRow } from './truth/list.ts';
import { logYou } from './you.ts';

/** What "That's wrong" offers to mark done; `title` is null when the never-say rules hold it. */
export type MarkDone = { id: string; title: string | null };

/**
 * "That's wrong" on a line of what the user's AI hears that is neither Uuli's claim nor a care (an
 * app time or list line): kept as the user's claim that the line is not right, so the summary
 * leaves it out. Gives the change, or null when the door kept it out.
 */
async function lineNotRight(text: string): Promise<number | null> {
  const done = await apply('thats-wrong', [
    {
      op: 'add',
      claim: {
        subject: 'self',
        text: `${NOT_RIGHT}${text}`,
        source: 'you',
        force: 'settles',
        bound: 'exact'
      }
    }
  ]);
  return done.added.length ? done.change : null;
}

/** What "That's wrong" on a summary line changed, for its Undo: a truth change, or a care. */
export type WrongUndo = { change: number } | { care: string; was: CareWas };

/**
 * "That's wrong" on a who_am_i line, by kind: Uuli's claim is replaced by the user's word, a care
 * answered Not right, any other line kept as not right. Null when nothing changed.
 */
export async function sayWrong(ref: ModelRef): Promise<WrongUndo | null> {
  if ('claim' in ref) {
    const c = await claimById(ref.claim);
    if (!c || (c.status !== 'standing' && c.status !== 'contested')) return null;
    const { change } = await notRight(c.id, { action: 'thats-wrong' });
    return change ? { change } : null;
  }
  if ('care' in ref) {
    const care = (await listCares()).find((c) => c.id === ref.care);
    if (!care || !(await answerCare(care.id, 'no'))) return null;
    const { status, answer, answered, skips, ask_after } = care;
    return { care: care.id, was: { status, answer, answered, skips, ask_after } };
  }
  const change = await lineNotRight(ref.line);
  return change ? { change } : null;
}

/** Undo on "That's wrong". False when the thing is gone or no longer as `sayWrong` left it. */
export async function undoWrong(undo: WrongUndo): Promise<boolean> {
  if ('care' in undo) return undoDecline(undo.care, undo.was);
  return (await undoChange(undo.change)) !== null;
}

/**
 * "That's wrong" on a chat answer, bound by id through the truth layer: the answer's refs
 * (`chat_messages.refs`, what its lines stated) name what it rested on. One claim of Uuli's among
 * them, and nothing else, is replaced by the user's words; several things, and Uuli asks "Did you
 * mean X or Y?" (`asking`), the first `CANDIDATES_MAX` in cite order, never picked by meaning;
 * none, and the words are kept as what they told Uuli. Never found by words. When the answer cited
 * exactly one open list item and the words say it is done, that item is offered to mark done, left
 * unchanged. Throws when no answer has this id.
 */
export async function correctAnswer(
  messageId: string,
  words: string
): Promise<{ offer: MarkDone | null; asking: Asking | null; change: number | null }> {
  const mem = await memory();
  const r = await mem.db.query<{ refs: unknown }>(
    `select refs from chat_messages where id = $1 and role = 'uuli'`,
    [messageId]
  );
  if (!r.rows[0]) throw new Error(`No answer has the id ${messageId}.`);
  const strings = (x: unknown) =>
    Array.isArray(x) ? x.filter((c): c is string => typeof c === 'string') : [];
  const targets: Target[] = [];
  for (const ref of strings(r.rows[0].refs)) {
    const t = await targetOf(ref);
    // The user's own words are not what an answer got wrong.
    if (t && !(t.kind === 'claim' && t.claim.source === 'you')) targets.push(t);
  }
  const claims = targets.filter((t) => t.kind === 'claim');
  const only = claims.length === 1 && targets.length === 1 ? claims[0] : null;
  const bound = await chatFix(
    words,
    only ? [{ target: only, tag: { lines: [], kind: 'claim' } }] : [],
    // Kept under the id their words give, so What you told Uuli names the line by it.
    { ask: only ? [] : targets.slice(0, CANDIDATES_MAX), handle: toldHandle(words.trim()) }
  ).catch((e: unknown) => {
    console.error('uuli: could not keep a correction to an answer as claims', e);
    return null;
  });
  // The user's words go in the log, as everything they say to Uuli does.
  await logYou('correction', { message: messageId, words });
  return {
    offer: await doneOffer(targets),
    asking: bound?.asking ?? null,
    change: bound?.change ?? null
  };
}

/**
 * The one list item the answer cited, by id, when it is open: the card offers to mark it done,
 * and the user's press says whether it is (no words are read for a done). A held title is offered
 * without it. Null otherwise.
 */
async function doneOffer(targets: readonly Target[]): Promise<MarkDone | null> {
  const items = targets.flatMap((t) => (t.kind === 'item' ? [t] : []));
  if (items.length !== 1) return null;
  const row = await listRow(items[0].id);
  if (!row || (row.status !== 'open' && row.status !== 'maybe-changed')) return null;
  const [held] = await (await openMatcher()).judge([judgedOf(row.title)]);
  return { id: row.id, title: held ? null : row.title };
}
