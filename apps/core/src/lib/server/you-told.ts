// The user's own words kept as something they told Uuli: from a chat's note tool, "Remember this"
// pressed as a note, or a fact chosen on What matters. One way in, so every path keeps the same
// claim, with every telling, and passes the same door. The words are kept as they typed them, with
// when they said them: nothing here reads what they mean. A note ends by its stored `holds`.
// docs/decisions/2026-12-09_what-you-tell-uuli-is-kept-in-your-words.md
import type { EventId, JsonValue } from '@uuli/contract';
import { toldAgain, toldClaim, toldHandle } from './truth/formed.ts';
import { standing } from './truth/now.ts';
import { logYou } from './you.ts';

/** The longest told line kept. */
export const TOLD_MAX_CHARS = 280;

/** The app a chat's Remember this and list changes name. */
export const CHAT_APP = 'Uuli chat';

/** A line the user told Uuli, as kept: its handle, whether it is new, and this telling. */
export interface Told {
  /** The handle its claim is kept under (`toldHandle`): its id on every screen. */
  handle: string;
  /** False when the same words were already kept: this telling joined that line. */
  fresh: boolean;
  /** This telling's logged event. */
  event: EventId;
  /** The truth change that kept it, for Undo; null when told before or bound by the caller. */
  change: number | null;
  /** The words as kept: as typed, spaces made single, cut to `TOLD_MAX_CHARS`. */
  words: string;
}

/**
 * Keeps the user's own words as their claim, logged through the door first. The door applies only
 * the secret and code checks, never a built-in category: these are their words, kept on this Mac.
 * `held` names the category that kept it out. The same words told again (and the same `because`,
 * when given) are one line, which gains the telling. Unless `claim` is false (the caller binds it
 * itself under the handle: a chat's note, a reveal answer), a new line is the user's claim here.
 */
export async function keepTold(
  words: string,
  kind: 'note' | 'remember' | 'told',
  body: { [key: string]: JsonValue } = {},
  now = new Date(),
  claim = true
): Promise<Told | { held: string }> {
  const text = words.replace(/\s+/g, ' ').trim().slice(0, TOLD_MAX_CHARS);
  const logged = await logYou(kind, { ...body, words: text });
  if (!logged.id) return { held: logged.withheld[0]?.category ?? 'custom' };
  // The same sentence said in other words of theirs (`because`, as typed) is its own line, so a
  // second amount or day is never folded into the first telling's words.
  const typed = typeof body.because === 'string' ? body.because.replace(/\s+/g, ' ').trim() : '';
  const handle = toldHandle(typed && typed !== text ? `${text}\n${typed}` : text);
  const [was] = await standing({ handles: [handle], sources: ['you'] });
  if (was) {
    await toldAgain(was, logged.id);
    return { handle, fresh: false, event: logged.id, change: null, words: text };
  }
  if (!claim) return { handle, fresh: true, event: logged.id, change: null, words: text };
  const made = await toldClaim(text, { handle, now, evidence: [logged.id] });
  if (!made) return { held: 'custom' };
  return { handle, fresh: true, event: logged.id, change: made.change, words: text };
}
