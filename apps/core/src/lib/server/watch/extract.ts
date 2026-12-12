// What in a message may go on the list when the user's AI does not read it. With "Let my AI sort
// what Uuli flags" on, the AI reads every new line (`sort.ts`) and its fields are the reading. With
// it off, or after a sort's last failed try, the ask reader on this Mac (`readAsk`, a head on the
// multilingual model) says whether someone's line asks the user something and whether the user's
// own line promises something, and the link check (`../scams.ts`) whether it looks like a scam.
// Nothing here reads a yes, a done, a date or who a line is for from its words.
// docs/decisions/2026-12-09_the-list-reads-no-words-without-your-ai.md
import { excerpt } from './excerpt.ts';
import type { Msg } from '@uuli/funnel';
import { readAsk, type AskRead } from '@uuli/models';
import { esc } from '../owner.ts';
import { scamCheck, scamTitle, unknownWithLink } from '../scams.ts';

export type KeeperKind = 'ask' | 'promise' | 'support' | 'plan' | 'remember' | 'scam';

/**
 * Who a line was aimed at, as stored on its row. `none` is a group line aimed at someone else.
 * Older rows may hold values the group gate no longer gives (`app`, `unchecked`, `after-you`,
 * `asks-you`); they are only kept.
 */
export type Aim =
  | 'direct'
  | 'app'
  | 'named'
  | 'unchecked'
  | 'reply'
  | 'after-you'
  | 'everyone'
  | 'asks-you'
  | 'none';

export interface Candidate {
  kind: KeeperKind;
  msg: Msg;
  /** The line itself, trimmed: the title until the AI gives one. */
  title: string;
  /** Why it is a candidate, for the AI and for tests. */
  why: string;
  /** Who the line was aimed at; absent before the gate runs. */
  aim?: Aim;
  /** A link from someone the user does not know: "Check this before you act" (`unknownWithLink`). */
  check?: true;
}

const trim = (s: string, n = 140) => (s.length > n ? excerpt(s, n - 1).trimEnd() + '…' : s);

/** A line as a candidate of the kind the user's AI or the reader on the Mac gave it. */
export function lineAs(msg: Msg, kind: KeeperKind, why: string): Candidate {
  return { kind, msg, title: trim(msg.text.trim()), why };
}

/**
 * A line's candidates with no AI: a scam when the link check flags it, else what the ask reader
 * read (`read`): someone else's line that asks the user something, or the user's own that promises
 * something. With no read (no head for the model in use), only the link check.
 */
export function candidates(
  msg: Msg,
  read: AskRead | null = null,
  /** With sorting off: whether the sender is someone the user knows (`unknownWithLink`). */
  known?: boolean
): Candidate[] {
  if (!msg.text.trim()) return [];
  const scam = scamCheck(msg) ?? (known === false ? unknownWithLink(msg, false) : null);
  if (scam)
    return [
      {
        kind: 'scam',
        msg,
        title: scamTitle(scam),
        why: scam.why,
        ...(scam.check ? { check: true as const } : {})
      }
    ];
  if (!read) return [];
  if (!msg.fromMe && read.kinds.includes('ask')) return [lineAs(msg, 'ask', 'someone asked')];
  if (msg.fromMe && read.kinds.includes('promise'))
    return [lineAs(msg, 'promise', 'you said you would')];
  return [];
}

/** `candidates` with the ask reader's read of the line, on this Mac. */
export async function readCandidates(msg: Msg): Promise<Candidate[]> {
  return candidates(msg, await readAsk(msg.text.trim()));
}

/** What the gate knows about a line beyond the line itself. */
export interface AimContext {
  /** The user's names, as stored: a line names them only in the same letters. */
  names: string[];
  /** It is an inline reply to the user's own message (by id). */
  replyToMine: boolean;
  /**
   * The user has written to this sender before (a mail they sent, a message in the same
   * conversation) or Contacts knows them. Looked up only for a mail.
   */
  dealtWith?: boolean;
}

/** The line holds one of the user's names as a whole word, exactly as stored, capital included. */
function namesUser(text: string, names: string[]): boolean {
  return names.some(
    (name) =>
      !!name.trim() &&
      new RegExp(`(?<![\\p{L}\\p{N}])@?${esc(name.trim())}(?![\\p{L}\\p{N}])`, 'u').test(text)
  );
}

/**
 * Who a line was aimed at, with no AI, by facts only: the user's own line, a one to one, an inline
 * reply to the user (by id), or their name exactly as stored. Any other group line is someone
 * else's. A received mail asks something of the user only on their To line, from someone they deal
 * with. With sorting on, the sorter's `for` says it instead.
 */
export function aimOf(msg: Msg, ctx: AimContext): Aim {
  if (msg.fromMe) return 'direct';
  if (namesUser(msg.text, ctx.names)) return 'named';
  if (msg.app === 'Mail') {
    if (msg.addressed === 'cc' || msg.addressed === 'none' || ctx.dealtWith === false)
      return 'none';
    return msg.group && ctx.replyToMine ? 'reply' : 'direct';
  }
  if (!msg.group) return 'direct';
  return ctx.replyToMine ? 'reply' : 'none';
}

/** The group gate: a line aimed at someone else gives no ask and no problem report. */
export function aimedOnly(cands: Candidate[], aim: Aim): Candidate[] {
  return cands
    .filter((c) => aim !== 'none' || (c.kind !== 'ask' && c.kind !== 'support'))
    .map((c) => ({ ...c, aim }));
}

/**
 * The words that name a thing, without dates and filler. Only for ranking which open items the
 * sorter is shown first (`openItemsFor`) and for the row's `subject`; never to join two things.
 */
export function subjectWords(text: string): string[] {
  return [
    ...new Set(
      text
        .toLowerCase()
        .replace(/https?:\/\/\S+/g, ' ')
        .replace(/\b\d{1,2}(:\d{2})?\s*(am|pm)?\b/g, ' ')
        .match(/[\p{L}][\p{L}'-]{2,}/gu) ?? []
    )
  ].filter((w) => !STOP.has(w));
}

/** How alike two subjects are: shared words over all words. */
export function overlap(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const B = new Set(b);
  const shared = a.filter((w) => B.has(w)).length;
  return shared / new Set([...a, ...b]).size;
}

/**
 * Two subjects say the same thing: they overlap by 0.4 and one says nothing the other does not.
 * No caller in the watcher: kept only for `truth/linked-event.ts` until its owner retires it.
 */
export function sameThing(a: string[], b: string[]): boolean {
  const has = (x: string[], y: string[]) => {
    const X = new Set(x);
    return y.every((w) => X.has(w));
  };
  return overlap(a, b) >= 0.4 && (has(a, b) || has(b, a));
}

const STOP = new Set(
  `the and for are but not you your yours with this that have has had was were will would could should can can't cannot
  from they them their what when where which who whom why how all any some our ours out about into over then than
  just also very really still yet too its it's i'm i'll i've we're we'll you're you'll let lets let's get got
  going gonna want wants need needs make made like okay sure yes yeah please thanks thank today tonight tomorrow
  monday tuesday wednesday thursday friday saturday sunday january february march april may june july august
  september october november december next this last week weekend month year time morning evening afternoon night
  noon there here been being does did doing done one two see know think say said tell told come came back`.split(
    /\s+/
  )
);
