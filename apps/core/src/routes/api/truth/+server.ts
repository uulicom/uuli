import { error, json } from '@sveltejs/kit';
import type { ClaimId, JsonValue } from '@uuli/contract';
import { sentencesOf } from '#lib/truth/sentences.ts';
import { correctAnswer } from '#lib/server/corrections.ts';
import { answerAsking } from '#lib/server/noted.ts';
import { TruthError } from '#lib/server/truth/apply.ts';
import {
  BindError,
  choose,
  claimById,
  claimByHandle,
  forgetIt,
  notGoing,
  notRight,
  partsNotRight,
  settleSlot,
  sorted,
  answerDoubt,
  stillOnList,
  stillRight,
  targetOf,
  undoChange
} from '#lib/server/truth/bind.ts';
import { HEADLINE } from '#lib/server/truth/formed.ts';
import { handlesOfNodes, rendering as renderingNow } from '#lib/server/truth/now.ts';
import { isSlot, isSubject, slotFits, validSlotValue } from '#lib/server/truth/slots.ts';

/**
 * What a press on a screen names, as the truth layer holds it: `?claim=` (a card that carries its
 * claim's id), `?handle=` (what a writer formed under it: a Mirror insight), `?node=` (Memory) or
 * `?rendering=reveal:headline`. Answers `{ target }`: the claim's id and its
 * sentences, or the rendering's key and its parts, so "Which part is wrong?" ticks name the same
 * sentences here and on the screen. `target` is null when nothing stands there.
 */
export async function GET({ url }) {
  const q = url.searchParams;
  const rendering = q.get('rendering');
  if (rendering) {
    if (rendering !== HEADLINE) error(400, 'rendering: only the headline is built yet');
    // The parts that show, in order: what the ticks count.
    const r = await renderingNow(rendering);
    return json({
      target: r?.shown.length ? { rendering, sentences: r.shown } : null
    });
  }
  const id = q.get('claim');
  if (id) {
    const c = await claimById(id);
    const up = c && (c.status === 'standing' || c.status === 'contested');
    return json({ target: up ? { claim: c.id, sentences: sentencesOf(c.text) } : null });
  }
  const node = q.get('node');
  // A node's claim, by the handle it was formed under: the one in play now.
  const handle = q.get('handle') ?? (node ? (await handlesOfNodes([node])).get(node) : null);
  const claim = handle ? await claimByHandle(handle) : null;
  return json({
    target: claim ? { claim: claim.id, sentences: sentencesOf(claim.text) } : null
  });
}

type Body = Record<string, unknown>;
const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const claimIdOf = (v: unknown): ClaimId | null =>
  typeof v === 'string' && /^c:[\w-]+$/.test(v) ? (v as ClaimId) : null;
const numbers = (v: unknown): number[] | null =>
  v === undefined
    ? []
    : Array.isArray(v) && v.every((n) => Number.isInteger(n) && n >= 0 && n < 100)
      ? (v as number[])
      : null;

/**
 * Every correction pressed on a card, bound by id (docs/decisions/2026-12-07_one-truth-layer.md):
 * - `{ action: 'not-right', claim, wrong?, words? }`: "Not right?" on a claim, `wrong` the
 *   sentences ticked (none: all). `{ action: 'not-right', rendering, wrong, words? }` is the same
 *   on built text (a headline sentence). Answers `{ change, kept, told, rewriting, stillRight }`:
 *   `told` is the user's words as they typed them, `rewriting` that their AI writes the belief again.
 * - `{ action: 'still-right', claim, right }`: the "Still right?" chip. `claim` may be an open
 *   list item (`item:<id>`): yes keeps it open, no takes it off the list. Or the line that doubted
 *   a note (`doubt:<claim>`): yes, the line holds and the note ends; no, the note stands.
 * - `{ action: 'choose', claim, ref, line? }`: "Did you mean X or Y?" answered; `ref` null is
 *   "Neither". With the chat line it was asked on, the line stops asking and answers `picked`,
 *   the line that says what the pick did.
 * - `{ action: 'not-going', ref }` and `{ action: 'sorted', a, b }`: Home's clash buttons, each
 *   ref a clash side's (`event:` or `item:`, or the older `node:` or `keeper:`).
 * - `{ action: 'settle-slot', subject, slot, value }`: a slot left open answered on a card, with
 *   one of its sides; `{ action: 'forget', subject }`: "Forget it" on it (an item put away, an
 *   event not gone to).
 * - `{ action: 'answer', message, words }`: "That's wrong" on a chat answer, bound by what it
 *   cited; answers `{ offer, asking?, change }`, `offer` the one cited item the words say is done.
 * - `{ action: 'undo', change }`: Undo on any of them.
 * Every answer carries `change`, for Undo. A ref or claim that names nothing answers 404.
 */
export async function POST({ request }) {
  const body = (await request.json().catch(() => null)) as Body | null;
  if (!body || typeof body.action !== 'string') error(400, 'Send an action.');
  try {
    switch (body.action) {
      case 'not-right': {
        const wrong = numbers(body.wrong);
        if (!wrong) error(400, 'wrong: sentence numbers');
        const words = body.words === undefined || body.words === null ? null : text(body.words);
        if (body.words && typeof body.words !== 'string') error(400, 'words: text');
        if (body.rendering === HEADLINE) {
          const done = await partsNotRight(HEADLINE, wrong, { words });
          return json({ ok: true, ...done });
        }
        const id = claimIdOf(body.claim);
        if (!id) error(400, 'claim: a claim id');
        const done = await notRight(id, { wrong, words });
        return json({ ok: true, ...done });
      }
      case 'still-right': {
        const item =
          typeof body.claim === 'string' && /^item:\S+$/.test(body.claim)
            ? body.claim.slice('item:'.length)
            : null;
        if (item && typeof body.right === 'boolean') {
          const done = await stillOnList(item, body.right);
          return json({ ok: true, change: done.change });
        }
        const doubt =
          typeof body.claim === 'string' && body.claim.startsWith('doubt:')
            ? claimIdOf(body.claim.slice('doubt:'.length))
            : null;
        if (doubt && typeof body.right === 'boolean') {
          const done = await answerDoubt(doubt, body.right);
          return json({ ok: true, change: done.change });
        }
        const id = claimIdOf(body.claim);
        if (!id || typeof body.right !== 'boolean') error(400, 'claim and right');
        const done = await stillRight(id, body.right);
        return json({ ok: true, change: done.change });
      }
      case 'choose': {
        const id = claimIdOf(body.claim);
        const ref = body.ref === null ? null : text(body.ref);
        const line = text(body.line);
        if (!id || (ref === null && body.ref !== null)) error(400, 'claim and ref');
        // Asked on a chat line: the line stops asking, and the note's Undo covers the pick.
        if (line) {
          const done = await answerAsking(line, id, ref);
          if (!done.ok) error(404, 'line: it asks no such question');
          return json({ ok: true, change: done.change, picked: done.picked });
        }
        if (!ref) error(400, 'ref: the line picked');
        const done = await choose(id, ref);
        return json({ ok: true, change: done.change });
      }
      case 'not-going': {
        const ref = text(body.ref);
        const t = ref ? await targetOf(ref) : null;
        if (!t) error(404, 'ref: no such event or item');
        const done = await notGoing(t);
        return json({ ok: true, change: done.change });
      }
      case 'sorted': {
        const a = text(body.a);
        const b = text(body.b);
        const ta = a ? await targetOf(a) : null;
        const tb = b ? await targetOf(b) : null;
        if (!ta || !tb) error(404, 'a, b: no such event or item');
        const done = await sorted(ta, tb);
        return json({ ok: true, change: done.change });
      }
      case 'settle-slot': {
        const subject = body.subject;
        const slot = body.slot;
        if (!isSubject(subject) || !isSlot(slot) || !slotFits(slot, subject))
          error(400, 'subject and slot');
        if (!validSlotValue(slot, body.value)) error(400, 'value: one the slot holds');
        const done = await settleSlot(subject, slot, body.value as JsonValue);
        return json({ ok: true, change: done.change });
      }
      case 'forget': {
        if (!isSubject(body.subject)) error(400, 'subject');
        const done = await forgetIt(body.subject);
        return json({ ok: true, change: done.change });
      }
      case 'answer': {
        // "That's wrong" on a chat answer: bound by the refs it cited; several, and Uuli asks.
        const message = text(body.message);
        const words = text(body.words);
        if (!message || !words) error(400, 'message and words');
        try {
          const { offer, asking, change } = await correctAnswer(message, words);
          return json({ ok: true, offer, ...(asking ? { asking } : {}), change });
        } catch (e) {
          if (e instanceof Error && e.message.startsWith('No answer')) error(404, e.message);
          throw e;
        }
      }
      case 'undo': {
        const change = body.change;
        if (typeof change !== 'number' || !Number.isInteger(change) || change < 1)
          error(400, 'change: a number');
        const done = await undoChange(change);
        if (!done) return json({ ok: false });
        return json({ ok: true, change: done.change });
      }
    }
  } catch (e) {
    if (e instanceof BindError) error(404, e.message);
    if (e instanceof TruthError) error(400, e.message);
    throw e;
  }
  error(400, 'Not an action Uuli knows.');
}
