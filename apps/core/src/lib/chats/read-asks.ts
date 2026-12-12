// "Let Uuli read <folder>?" under an answer: a chat's read tool was refused only because the folder
// is not one Uuli reads yet, or is set to titles and dates only. The answer keeps the offer in its
// trail; one press adds the folder and asks the question again. Plain TypeScript, read by the chat
// page and the server. docs/decisions/2026-12-10_a-chat-offers-the-folder-it-could-not-read.md

/** Why the folder was offered: not picked yet, or picked with titles and dates only. */
export type ReadAskKind = 'outside' | 'titles';

/** One folder an answer offers to add, and the user's answer once they gave it. */
export interface ReadAsk {
  /** The folder's real path, as Settings saves it. */
  path: string;
  /** The same folder as the user writes it: `~/…` under the home folder. */
  shown: string;
  kind: ReadAskKind;
  answer?: 'yes' | 'no';
}

/** The most folders one answer offers. */
export const READ_ASKS_MAX = 3;

/** The offers an answer's trail keeps, or none. Anything malformed reads as none. */
export function readAsksIn(trail: unknown): ReadAsk[] {
  const kept = (trail as { readAsks?: unknown } | null)?.readAsks;
  if (!Array.isArray(kept)) return [];
  return kept
    .flatMap((x): ReadAsk[] => {
      const a = x as Partial<ReadAsk> | null;
      if (!a || typeof a.path !== 'string' || typeof a.shown !== 'string') return [];
      if (a.kind !== 'outside' && a.kind !== 'titles') return [];
      const answer = a.answer === 'yes' || a.answer === 'no' ? { answer: a.answer } : {};
      return [{ path: a.path, shown: a.shown, kind: a.kind, ...answer }];
    })
    .slice(0, READ_ASKS_MAX);
}
