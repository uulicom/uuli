// "Remember this", from a chat, Your list or the panel: one helper asks the app to keep it and
// decides what the user is told when Uuli kept it out or the request failed, so every button
// says it the same way.
import type { SensitiveCategory } from '@uuli/contract';
import { CORRECTION_NOT_SAVED } from '#lib/api.ts';

/** What the user is told when the door kept it out: the secret check, or one of their own rules. */
export const HELD_LINE = {
  credentials: 'That looks like it holds a password or key, so Uuli kept it out.',
  rule: 'Uuli kept that out. It matches one of your Never keep rules.'
} as const;

/**
 * What a Remember button is told: kept, with the Undo the core holds for it, or the line to show.
 * `told` says it was kept as something the user told Uuli, not as a list item; `changed` is the
 * line for a typed change that moved an item already on the list instead.
 */
type Remembered =
  | {
      ok: true;
      undo: string | null;
      told?: true;
      already?: true;
      changed?: string;
      /** The item just added, and the open one it may be the same job as ("Same as …? Join"). */
      same?: SameAs;
    }
  | { ok: false; message: string };

/** A new item from the Add box that may be one already listed: Join makes them one. */
export interface SameAs {
  /** The item just added. */
  added: string;
  /** The item already on the list, and its title. */
  id: string;
  title: string;
}

/** The line for a category the door held, from Remember or from Change. */
export function heldLine(held: string): string {
  return held === ('credentials' satisfies SensitiveCategory)
    ? HELD_LINE.credentials
    : HELD_LINE.rule;
}

/**
 * Asks Uuli to keep a thing: on the list, or, when they chose Keep as a note, as something they
 * told Uuli. When it was not kept, `message` is the line to show: why
 * Uuli kept it out, or, when the app could not be reached or answered with an error, that it did
 * not save. A failure is a value, not a throw, so no button can stay silent.
 */
export async function rememberThis(
  body: {
    text: string;
    app?: string;
    context?: string;
    due?: string;
    /** The person typed `text` themselves; picked text (a message, a selection, an answer) did not. */
    typed: boolean;
    /** The person chose Keep as a note: kept as something they told Uuli, not a list item. */
    kind?: 'note' | 'item';
  },
  onAdded?: (id: string) => void
): Promise<Remembered> {
  type Answer =
    | {
        ok: true;
        id?: string;
        undo: string | null;
        told?: boolean;
        already?: boolean;
        changed?: string;
        same?: { id: string; title: string };
      }
    | { ok: false; held: string };
  let answer: Answer;
  try {
    const r = await fetch('/api/remember', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (!r.ok) return { ok: false, message: CORRECTION_NOT_SAVED };
    // The route's own answer (`routes/api/remember/+server.ts`): `ok` and `undo`, or `held`.
    answer = (await r.json()) as Answer;
  } catch {
    // Unreachable, or an answer that is not JSON: either way nothing is known to be kept.
    return { ok: false, message: CORRECTION_NOT_SAVED };
  }
  if (answer.ok && answer.id) onAdded?.(answer.id);
  if (answer.ok)
    return {
      ok: true,
      undo: answer.undo,
      ...(answer.told ? { told: true } : {}),
      ...(answer.already ? { already: true } : {}),
      ...(typeof answer.changed === 'string' ? { changed: answer.changed } : {}),
      ...(answer.same && answer.id
        ? { same: { added: answer.id, id: answer.same.id, title: answer.same.title } }
        : {})
    };
  return { ok: false, message: heldLine(answer.held) };
}

/**
 * The panel's "Remember this". What the person typed is the title; with nothing typed, the start
 * of the selection is, and that may be someone else's words, so it goes as not typed. The
 * selection always goes as `context`, so the door reads it too, not only
 * the line kept as the title. Null when there is nothing to remember.
 */
export async function rememberFromPanel(panel: {
  instruction: string;
  subject: string;
  app?: string;
}): Promise<Remembered | null> {
  const typed = panel.instruction.trim();
  const text = typed || panel.subject.slice(0, 200);
  if (!text) return null;
  return rememberThis({
    text,
    app: panel.app,
    context: panel.subject.slice(0, 2000),
    typed: typed !== ''
  });
}
