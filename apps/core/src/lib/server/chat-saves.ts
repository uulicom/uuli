// What a chat does that a button elsewhere does. A piece the user asks to have saved goes to Uuli
// Drafts through Make something's own save (`saveDraft`): Markdown on this computer, journaled with
// Undo, never sent. The AI declares it with the draft tool's `save` and a title; nothing is read
// from the answer's words. Sending stays on its button, and the calendar on its tools.
// Decision: docs/decisions/2026-12-06_a-chat-does-what-the-buttons-do.md.
import { basename } from 'node:path';
import { saveDraft } from './drafts.ts';

/**
 * What a chat says of the buttons elsewhere, in the system text where the Saved rule was: a save
 * goes through the draft tool's `save`, the calendar through its tools, and a button is named
 * only where the item's line names it.
 */
export const BUTTONS_RULE =
  'Each card already stays in this chat. Keeping a draft here needs no file. Only when they ask for a file or to save to their drafts folder, call draft with save true and a short title; Uuli saves it in Uuli Drafts with Undo and says where, so never say yourself that it is saved, and never say it cannot be saved. Uuli changes their calendar from a chat only through its calendar tools, when this chat has them; without them, say this chat cannot change the calendar here, and never make an .ics file instead. Uuli never sends a message from a chat; never say there is no way to. A line under "Their list" ends with the buttons that item has in Tasks, after "Buttons:". Name a button only for an item whose line names it, and say only what that line says it does: for a date, press Add to Calendar on that item in Tasks, which puts it on their calendar with Undo; for a reply, open Chats on that item in Tasks and press Draft a reply or Get it ready, read it, then press Send in Messages (in Messages) or Copy (in any other app). An item whose line names no button has none of these, so never send them to one; for a message you wrote here, they copy it from this answer and send it themselves.';

/** A draft a chat asks Uuli to save: a short title and the piece itself. */
export interface SavedDraft {
  title: string;
  body: string;
}

/**
 * Saves a chat's draft through Make's own save and gives the line the answer ends with: where it
 * went, or that it was not saved.
 */
export async function saveFromChat(d: SavedDraft, now = new Date()): Promise<string> {
  try {
    const title = d.title.replace(/\s+/g, ' ').trim().slice(0, 80) || 'Draft from a chat';
    const { file, local } = await saveDraft(title, d.body, { now });
    const where = local ? "Uuli's own Drafts folder" : 'Documents, in Uuli Drafts';
    return `Saved in ${where}, as "${basename(file)}". Undo is in Settings, under What Uuli changed.`;
  } catch (e) {
    console.error('uuli: a chat could not save a draft', e);
    return "I couldn't save it to Uuli Drafts just now. Copy it, or try Make something.";
  }
}

/** The piece each turn's draft tool asked to save, with `save: true` (`live/server.ts`). */
const toSave = new WeakMap<object, Map<number, SavedDraft>>();

/**
 * The draft tool's `save: true`: the piece and its title kept on the turn, saved once the answer
 * is in (`chats.ts`). A revision replaces only its own card. What the AI is told.
 */
export function saveOn(
  turn: object,
  d: SavedDraft,
  card: number,
  save: boolean | undefined
): string {
  if (!d.body.trim()) return 'Nothing to save: give the piece itself.';
  const pieces = toSave.get(turn) ?? new Map<number, SavedDraft>();
  const previous = pieces.get(card);
  if (save === false) pieces.delete(card);
  if (save === false || (!save && !previous)) return '';
  pieces.set(card, { title: d.title || previous?.title || '', body: d.body });
  toSave.set(turn, pieces);
  return 'Uuli saves the piece to Uuli Drafts when you answer, and says where under your answer.';
}

/** The piece the turn's draft tool asked to save, or none. */
export const savedOf = (turn: object | null | undefined): SavedDraft[] =>
  Array.from((turn && toSave.get(turn))?.values() ?? []);
