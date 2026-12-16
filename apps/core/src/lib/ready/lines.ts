// How a ready card names and lays out what Get it ready made. Plain TypeScript, so a test loads it.
import { yourWords, type KeeperView } from '#lib/keepers/types.ts';

export function replyActions(inList: boolean, dirty: boolean) {
  const review = inList || dirty;
  return {
    review,
    sendLabel: review ? 'Review message' : 'Send in Messages',
    copyLabel: dirty ? 'Save and copy' : 'Copy'
  };
}

export type Shape = 'reply' | 'plan' | 'checklist' | 'payment';

/** The card's label: where a reply goes, or what the thing is when it is not a message. */
export function shapeLabel(shape: Shape, sends: boolean, app: string | null): string {
  if (shape === 'checklist') return 'A checklist for you';
  if (shape === 'plan') return 'A plan for you';
  if (shape === 'payment') return 'A payment note for you';
  return sends ? 'Text in Messages' : `A reply for ${app ?? 'you to send'}`;
}

/** What an item needs for `owesReply` to read it. */
export interface Asked {
  kind: string;
  title: string;
  committed: boolean;
}

/**
 * A job the user does with someone else: "ring the surgery", "call the dentist", "book a table".
 * The help is the call or the booking itself; a word back to whoever asked comes second.
 */
export const JOB_WITH_OTHERS =
  /\b(?:call|ring|phone|book|rebook|reschedule|cancel)\s+(?:up\s+)?(?:the|a|an|our|my|your|their|his|her)\b/i;

/**
 * Whether Get it ready writes a reply: someone asked the user a question and has no yes yet. For
 * anything else, and for a job done with someone else, it may be a plan, a checklist or a
 * payment note, so the AI picks.
 */
export const owesReply = (k: Asked): boolean =>
  (k.kind === 'ask' || k.kind === 'support') &&
  !k.committed &&
  k.title.includes('?') &&
  !JOB_WITH_OTHERS.test(k.title);

/**
 * Whether the user already answered this ask in the conversation ("Sounds good"). What is left is
 * doing it, not a reply, so no reply is got ready.
 */
export const answered = (k: Pick<KeeperView, 'kind' | 'committed' | 'reply' | 'history'>) =>
  (k.kind === 'ask' || k.kind === 'support') && k.committed && !!yourWords(k);

/** A reply can be got ready for something owed to a person: an ask, a promise, a problem report. */
export const canReady = (
  k: Pick<KeeperView, 'who' | 'kind' | 'committed' | 'reply' | 'history'> & { status: string }
) =>
  !!k.who &&
  (k.kind === 'ask' || k.kind === 'promise' || k.kind === 'support') &&
  !answered(k) &&
  k.status !== 'done' &&
  k.status !== 'dismissed';

/**
 * Whether Get it ready writes a reply: the person asked for one ("Draft a reply to Sam" on Home,
 * `asked`), or someone still waits on their answer (`owesReply`). Else the AI picks by the job.
 */
export const writesReply = (k: Asked, asked = false): boolean => asked || owesReply(k);

/**
 * Whether Home offers "Draft a reply" for an item: not for a job done with someone else, whose
 * help is the plan its own Get it ready makes.
 */
export const replyFits = (k: Pick<Asked, 'title'>): boolean => !JOB_WITH_OTHERS.test(k.title);

/** What the card says while Get it ready works: a reply only when it will be one. */
export const workingLine = (k: Asked, asked = false): string =>
  writesReply(k, asked)
    ? 'Writing a reply in your voice. This can take a minute.'
    : 'Getting this ready in your voice. This can take a minute.';

/** A list mark at the start of a line: "- ", "* ", "• ", "[ ] ", "[x] " or "1. ". */
const MARK = /^\s*(?:[-*•]\s+|\[[ xX]?\]\s*|\d+[.)]\s+)+/;

/**
 * A checklist or plan as one thing per line, marks taken off. A list written on one line ("a; b;
 * c" or "a • b") is split too, so no item runs into the next and none is lost.
 */
export function listItems(text: string): string[] {
  let lines = text.split('\n');
  if (lines.filter((l) => l.trim()).length === 1) lines = lines[0].split(/\s*(?:;|\s•\s)\s*/);
  return lines.map((l) => l.replace(MARK, '').trim()).filter(Boolean);
}
