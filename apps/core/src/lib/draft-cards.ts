// The drafts under a chat answer: each message, reply, note or post the chat's AI wrote for the
// user to send, as it declared it with its `draft` call (`lib/server/live/draft-tool.ts`). A card
// is the call: who it is for and the text, line breaks as written. Nothing here reads an answer's
// words: a quote block in an answer is only a quote. Plain TypeScript, read by the chat page, the
// chat's history and the say harness.
// Decision: docs/decisions/2026-12-09_a-piece-is-what-the-ai-declared.md.

/** What kind of piece a card is, as the AI declared it. */
export const DRAFT_AS = ['text', 'email', 'note', 'post'] as const;
export type DraftAs = (typeof DRAFT_AS)[number];

/** The longest piece one card keeps. */
export const DRAFT_CHARS = 8_000;

/** One draft card, as an answer keeps it in its trail. */
export interface ChatDraft {
  /** The card's number in its answer, from 1: a later call that writes it again names it. */
  n: number;
  /** Who it is for, as the AI named them ("Hal", "your partner"); null for the user's own. */
  to: string | null;
  as: DraftAs;
  /** The words as the user sees them, stand-ins in the words this reader may see. */
  text: string;
  /** "Let my AI study how I write" was off when it was written. */
  unstudied?: true;
  /** What to check before sending, said from state by id (`beforeYouSend`), never the AI's words. */
  before?: string;
}

/** One card as kept, or null: a number, a kind, and words of its own. */
function readDraft(x: unknown): ChatDraft | null {
  const d = x as Partial<Record<keyof ChatDraft, unknown>> | null;
  if (!d || typeof d !== 'object' || typeof d.text !== 'string' || !d.text.trim()) return null;
  if (typeof d.n !== 'number' || !(DRAFT_AS as readonly unknown[]).includes(d.as)) return null;
  return {
    n: d.n,
    to: typeof d.to === 'string' && d.to.trim() ? d.to.trim() : null,
    as: d.as as DraftAs,
    text: d.text.slice(0, DRAFT_CHARS),
    ...(d.unstudied === true ? { unstudied: true as const } : {}),
    ...(typeof d.before === 'string' && d.before ? { before: d.before } : {})
  };
}

/** The draft cards an answer's trail keeps (`drafts`), in order. None when it kept none. */
export function draftsIn(trail: unknown): ChatDraft[] {
  const kept = (trail as { drafts?: unknown } | null)?.drafts;
  if (!Array.isArray(kept)) return [];
  return kept.map(readDraft).filter((d): d is ChatDraft => !!d);
}

/** A chat line as the version helpers read it. */
interface PieceLine {
  id: string;
  role: string;
  trail?: unknown;
}

const samePiece = (a: ChatDraft, b: ChatDraft) => a.as === b.as && a.to === b.to;

/**
 * The cards a later answer wrote again: the same kind for the same reader further down the chat.
 * Each is named `<line id>:<card number>`. The chat folds them to one line, so the newest version
 * is the one in view. A card for someone else, or of another kind, is its own piece and stays.
 */
export function olderVersions(lines: readonly PieceLine[]): Set<string> {
  const older = new Set<string>();
  const later: ChatDraft[] = [];
  for (const l of [...lines].reverse()) {
    if (l.role !== 'uuli') continue;
    const cards = draftsIn(l.trail);
    for (const d of cards) if (later.some((x) => samePiece(x, d))) older.add(`${l.id}:${d.n}`);
    later.push(...cards);
  }
  return older;
}

export const draftSlot = (chat: string, line: string, n: number) => `card:${chat}:${line}:${n}`;

/** A short follow-up needs exactly one saved draft as its target. */
export const endsOnPiece = (
  lines: readonly PieceLine[],
  editing?: (line: string, n: number) => boolean
): boolean => {
  const last = lines.at(-1);
  if (last?.role !== 'uuli') return false;
  const drafts = draftsIn(last.trail);
  return drafts.length === 1 && !editing?.(last.id, drafts[0].n);
};

/** What starts each card under an answer, as the chat's AI reads its own earlier cards. */
export const CARD_HEAD = 'Draft card';

/**
 * An answer's words with the cards under it, for the chat's history: the AI reads its own earlier
 * pieces as the person sees them, so "make it shorter" works from the card.
 */
export function withDrafts(text: string, trail: unknown): string {
  const cards = draftsIn(trail);
  if (!cards.length) return text;
  return [
    text,
    ...(cards.length > 1 ? [`Draft set (${cards.length} pieces):`] : []),
    ...cards.map((d) => `${CARD_HEAD} ${d.n}, ${d.as}${d.to ? ` to ${d.to}` : ''}:\n${d.text}`),
    ...(cards.length > 1 ? ['End of draft set.'] : [])
  ]
    .filter((t) => t.trim())
    .join('\n\n');
}
