// One list item's state, read from its row, and the one reader of where it sits
// (docs/decisions/2026-12-09_your-list-item-has-one-state.md). Plain TypeScript with no server
// import, so Home, Your list, Your day, the counts, a chat's list lines and the MCP answer all ask
// the same two functions: `stateOf(row)` and `sectionOf(state)`. The one writer is
// `applyChange` in `lib/server/watch/item-state.ts`.
import {
  dueFrom,
  type Due,
  type Holder,
  type ItemAnswer,
  type ItemSection,
  type ItemState,
  type ItemStatus
} from '@uuli/contract';

/** A history line as the state reads it: `answer` marks the line the writer set the answer with. */
export interface StateLine {
  change: string;
  answer?: ItemAnswer;
}

/** The row fields the state is read from. History and reply refine the answer when a reader has them. */
export interface StateRow {
  status: string;
  kind: string;
  committed: boolean;
  title: string;
  due: string | Date | null;
  due_day: string | null;
  who?: string | null;
  waiting_on?: string | null;
  reply?: string | null;
  history?: readonly StateLine[];
}

/** The history line the writer starts a "no" with; Your list's `SAID_NO` and `saidNo` are it. */
export const SAID_NO_LINE = 'You said no, and still owe them an answer';

/** Someone asked the user for it: only then is there a yes or a no to give. */
const asked = (kind: string) => kind === 'ask' || kind === 'support';

/** Who has it now: `you`, the person the user waits on, or `them` when no one was named. */
export const holderOf = (k: Pick<StateRow, 'waiting_on'>): Holder =>
  k.waiting_on === null || k.waiting_on === undefined ? 'you' : k.waiting_on || 'them';

/** The item's status in the state's three words. "May have changed" is still open. */
export function statusOf(status: string): ItemStatus {
  if (status === 'done' || status === 'past') return 'done';
  if (status === 'dismissed') return 'dropped';
  return 'open';
}

/**
 * Where the user stands with whoever asked. Whether it is a yes is the row's `committed`, and
 * whether anyone asked is its kind, which every reader has, so every reader puts it in the same
 * section; the newest line the writer marked says which yes (yes or offered) or which not-yes
 * (asked, maybe or no). A row with no such line is read as it always was: a promise the user
 * offered, a taken-on ask a yes, an ask not taken on asked (maybe when they replied, no when their
 * newest word was a no), and anything nobody asked for none.
 */
export function answerOf({ committed, ...k }: StateRow): ItemAnswer {
  const lines = k.history ?? [];
  let marked: ItemAnswer | undefined;
  for (let i = lines.length - 1; i >= 0 && !marked; i--) marked = lines[i].answer;
  if (committed) {
    if (marked === 'yes' || marked === 'offered') return marked;
    return k.kind === 'promise' ? 'offered' : asked(k.kind) ? 'yes' : 'none';
  }
  // A plan's answer is only what the user said of it: it sits in Dates ahead either way.
  if (k.kind === 'plan')
    return marked === 'asked' || marked === 'maybe' || marked === 'no' ? marked : 'none';
  // Not a yes, and nobody asked: nothing to answer. The writer makes an item it gives a not-yes an
  // ask, so whether an item waits on the user never needs its history.
  if (!asked(k.kind)) return 'none';
  if (marked === 'asked' || marked === 'maybe' || marked === 'no') return marked;
  const last = [...lines].reverse().find((h) => !h.change.startsWith('Your note: '));
  if (last?.change.startsWith(SAID_NO_LINE)) return 'no';
  return k.reply?.trim() ? 'maybe' : 'asked';
}

/** The row's due as the state holds it. */
export const dueOfRow = (k: Pick<StateRow, 'due' | 'due_day'>): Due | null =>
  dueFrom(
    k.due === null ? null : new Date(k.due).toISOString(),
    k.due_day ? String(k.due_day).slice(0, 10) : null
  );

/** One item as it stands: the five fields every reader shows the same. */
export const stateOf = (k: StateRow): ItemState => ({
  holder: holderOf(k),
  answer: answerOf(k),
  status: statusOf(k.status),
  due: dueOfRow(k),
  title: k.title
});

/**
 * The one reader: which section an item sits in, from its state alone. Closed is Done; a plan is
 * Dates ahead; someone else holding it is Waiting on them; an ask not yet a yes is Waiting on you;
 * everything else the user is on. Only a plan needs its kind.
 */
export function sectionOf(s: ItemState & { kind?: string }): ItemSection {
  if (s.status !== 'open') return 'Done';
  if (s.kind === 'plan') return 'Dates ahead';
  if (s.holder !== 'you') return 'Waiting on them';
  if (s.answer === 'asked' || s.answer === 'maybe' || s.answer === 'no') return 'Waiting on you';
  return "You're on it";
}

/** A row's section: `sectionOf(stateOf(row))` with its kind. */
export const sectionOfRow = (k: StateRow): ItemSection =>
  sectionOf({ ...stateOf(k), kind: k.kind });

/**
 * The section from only the fields that place it (status, kind, whether it is a yes, who has it),
 * for a view that has no due or title to hand: the order, the card predicates.
 */
export const sectionOfFields = (
  k: Pick<StateRow, 'status' | 'kind' | 'committed' | 'waiting_on' | 'reply' | 'history'>
): ItemSection =>
  sectionOf({
    holder: holderOf(k),
    answer: answerOf({ ...k, title: '', due: null, due_day: null }),
    status: statusOf(k.status),
    due: null,
    title: '',
    kind: k.kind
  });

/** The fields `answerOf` reads, for a reader that has no due or title to hand. */
type AnswerFields = Pick<StateRow, 'kind' | 'committed' | 'reply' | 'history'>;

/** `answerOf` for a view that has only the fields the answer is read from. */
const answerOfFields = (k: AnswerFields): ItemAnswer =>
  answerOf({ ...k, status: 'open', title: '', due: null, due_day: null });

/**
 * Whether the user is on it: they said yes or offered, or nobody asked and it is their own to do
 * (something to remember). A plan is a date the user agreed to or not, its only answer; a scam is a
 * warning, never taken on. The order's lift, the slipping mark and Home's dates line read this.
 */
export function takenOn(k: AnswerFields & Pick<StateRow, 'waiting_on'>): boolean {
  const { committed, kind } = k;
  if (kind === 'plan') return committed;
  if (kind === 'scam') return false;
  const a = answerOfFields(k);
  if (a === 'yes' || a === 'offered') return true;
  return a === 'none' && holderOf(k) === 'you';
}

/** Whether the user said yes to someone's ask: an ask or a problem report with a yes. */
export const saidYesTo = (k: AnswerFields): boolean =>
  asked(k.kind) && (answerOfFields(k) === 'yes' || answerOfFields(k) === 'offered');

/** Whether the answer is a not-yes the user gave (a maybe or a no), so a yes is still owed. */
export const notYetYes = (k: AnswerFields): boolean => {
  const a = answerOfFields(k);
  return a === 'asked' || a === 'maybe' || a === 'no';
};

/**
 * What a card says of where the user stands with an item: one label for each state, read from
 * who has it, the answer and who asked (`asker`, null when the user put it there themselves).
 * Someone else holding it says who has it, and a yes only when there was one: a hand-off is never
 * "You said yes" (Priya, eval 16). Every card and the property test read this.
 */
export function labelOf(
  s: Pick<ItemState, 'holder' | 'answer'> & { asker: string | null }
): string {
  const yes = s.answer === 'yes' ? 'You said yes' : s.answer === 'offered' ? 'You offered' : null;
  if (s.holder !== 'you') {
    const has = `With ${s.holder === 'them' ? 'them' : s.holder} now`;
    return yes ? `${yes} · ${has.charAt(0).toLowerCase()}${has.slice(1)}` : has;
  }
  if (yes) return yes;
  if (s.answer === 'maybe') return 'You said maybe';
  if (s.answer === 'no') return 'You said no';
  if (s.answer === 'asked') return s.asker ? `${s.asker} asked` : 'Asked of you';
  return s.asker ? `From ${s.asker}` : 'You added this';
}

/**
 * When an item last changed: its newest history line, else when it was found. An item changed
 * today is live again, whenever it was first found (Arjun, eval 16: an old ask he had just
 * answered folded into "Older").
 */
export function changedAt(k: {
  found: string | Date;
  history?: readonly { at: string }[];
}): number {
  let at = new Date(k.found).getTime();
  for (const h of k.history ?? []) {
    const t = Date.parse(h.at);
    if (t > at) at = t;
  }
  return at;
}
