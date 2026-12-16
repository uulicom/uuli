// Make something's words, plain TypeScript so a test can read them. The screen is a front door:
// one box that opens a chat, the replies someone is waiting for, the pieces still in a chat and
// the pieces kept as files. Nothing here reads a message's words.
import type { DraftAs } from '#lib/draft-cards.ts';
import type { Words } from '#lib/platform.ts';

/** What Uuli holds that the user can reply to (`replyables` in `lib/server/drafts.ts`). */
export interface Replyable {
  ref: string;
  who: string | null;
  app: string | null;
  place: string | null;
  text: string;
  at?: string;
  /** Whether `text` is the other person's own words; else it is the item's title. */
  theirs?: boolean;
  /** A list item the user wrote themselves: no one is waiting on a reply to it. */
  mine?: boolean;
}

/** A piece still in a chat (`/api/chats/pieces`). */
export interface ChatPiece {
  chat: string;
  title: string;
  at: string;
  versions: number;
  as: DraftAs;
  to: string | null;
  first: string | null;
}

/** A piece kept as a file (`/api/draft?saved`). */
export interface KeptPiece {
  id: string;
  title: string;
  file: string;
}

export const onList = (r: Replyable) => r.ref.startsWith('list:');

/** At most this many replies are offered: the list's first, then recent messages. */
export const REPLIES_SHOWN = 4;

/**
 * The replies the door offers: only where Uuli knows who to answer and the item is not the user's
 * own note, the list's own first.
 */
export function repliesShown(all: Replyable[]): Replyable[] {
  const named = all.filter((r) => r.who?.trim() && !r.mine);
  return [...named.filter(onList), ...named.filter((r) => !onList(r))].slice(0, REPLIES_SHOWN);
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The screen's answer: how many replies wait and how many pieces are in a chat. */
export function makeLede(waiting: number, pieces: number): string {
  const parts = [
    waiting ? `${count(waiting, 'reply is', 'replies are')} waiting on you.` : '',
    pieces ? `${count(pieces, 'piece is', 'pieces are')} in progress.` : ''
  ].filter(Boolean);
  return parts.length
    ? parts.join(' ')
    : 'Say what you want. Uuli writes it the way you write, and never sends.';
}

/**
 * The first line of the chat a reply opens, in the user's own voice. It names who and where, never
 * their words: the chat's AI looks the message up itself, so it reaches it fenced.
 */
export function replyAsk(r: Replyable): string {
  const who = r.who?.trim() ?? 'them';
  if (onList(r)) return `Draft a reply to ${who}. It is the one on my list.`;
  return `Draft a reply to ${who}'s newest message${r.app ? ` in ${r.app}` : ''}.`;
}

/** Where a reply's message came from: "Messages, on your list". */
export function replyWhere(r: Replyable): string {
  const where = [r.app, r.place].filter(Boolean).join(' ');
  return [where, onList(r) ? 'on your list' : ''].filter(Boolean).join(', ');
}

/** Ways in for someone who wants a nudge: each fills the box with a start they finish. */
export const STARTERS = [
  { label: 'A post', stem: 'Write a post about ' },
  { label: 'An outline', stem: 'Outline ' },
  { label: 'Ideas', stem: 'Give me ideas for ' },
  { label: 'A checklist', stem: 'Draft a checklist for ' }
] as const;

const KIND: Record<DraftAs, string> = {
  text: 'A text',
  email: 'An email',
  note: 'A note',
  post: 'A post'
};

/** One line under a piece in a chat: "A text to Sam, version 2". */
export function pieceLine(p: ChatPiece): string {
  const what = p.to ? `${KIND[p.as]} to ${p.to}` : KIND[p.as];
  return p.versions > 1 ? `${what}, version ${p.versions}` : what;
}

/** The changes one press asks for under a chat's newest piece. Each is sent as the user's line. */
export const QUICK_CHANGES = ['Shorter', 'Warmer', 'More direct'] as const;

/** Where this Mac keeps pieces: `local` is Uuli's own folder, false Documents, null not known. */
export function keptWhere(local: boolean | null, w: Words): string {
  if (local === null) return '';
  return local
    ? `Kept pieces are files in Uuli's own folder on this ${w.computer}, because your Documents folder syncs to ${w.cloud}.`
    : `Kept pieces are files in Documents, in Uuli Drafts, on this ${w.computer}.`;
}
