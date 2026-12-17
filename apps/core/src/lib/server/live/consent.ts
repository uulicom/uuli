// The consent gate: one answer, act, offer or refuse, for every change any caller asks. It never
// reads what the words say. It reads where they came from (typed by the user this turn, or not),
// whether the change can be undone, and whether the words the call rests on (`because`) are found
// in what the user typed. Once someone else's words reached the AI (a tainted turn, `taint.ts`),
// every change waits on a card. A wrong "no" costs one tap on an offer card, never the task. Only
// what a hard rule forbids is refused, and a send is never asked of this gate at all: a message
// leaves only by the approve route, on its own button, with its 10 second hold.
// docs/decisions/2026-12-09_a-change-acts-on-your-own-words-and-can-always-be-undone.md
// docs/decisions/2026-12-10_after-someone-elses-words-every-change-waits.md
import type { BecauseSaid, ChangeKind, ConsentInput, ConsentVerdict } from '@uuli/contract';
import { heardVerdict } from '../ai/debug-log.ts';
import { ownWords } from '../chat/own-words.ts';
import { othersReadIn, tainted, type ReadLine, type TurnTaint } from './taint.ts';

export { othersReadIn, type ReadLine };

/**
 * Scripts written without spaces between words: each of their letters is a word of its own, so a
 * span of them is found inside a longer run.
 */
const NO_SPACES = /([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}])/gu;

/**
 * Words as the gate compares them: case, accents written two ways, curly quotes and every mark
 * between words made alike, so "Leave it with me!" holds "leave it with me". Letters and digits
 * only, joined by single spaces.
 */
export function wordsOf(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[‘’ʼ]/g, "'")
    .replace(NO_SPACES, ' $1 ')
    .replace(/[^\p{L}\p{N}\p{M}']+/gu, ' ')
    .replace(/(^|\s)'+|'+(?=\s|$)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Marks that wrap words the user put in quotation marks, inside `typed`. Never typed by anyone. */
const QUOTE_OPEN = '\uE000';
const QUOTE_CLOSE = '\uE001';

/**
 * What the user typed, as a caller passes it in `ConsentInput.typed`: their words, with what they
 * put in quotation marks (a message they pasted, a line for someone else) marked as not their own.
 * A `because` that rests only on quoted words never acts; "use 'a family commitment'" does, since
 * "use" is theirs.
 */
export function typedOf(text: string): string {
  let out = text;
  let from = 0;
  for (const q of ownWords(text).quoted) {
    const at = out.indexOf(q, from);
    if (at < 0) continue;
    out = `${out.slice(0, at)}${QUOTE_OPEN}${q}${QUOTE_CLOSE}${out.slice(at + q.length)}`;
    from = at + q.length + 2;
  }
  return out;
}

/** The words of `typed`, each with whether it sat in quotation marks. */
function tokensOf(typed: string): { w: string; quoted: boolean }[] {
  const out: { w: string; quoted: boolean }[] = [];
  let quoted = false;
  for (const piece of typed.split(/([\uE000\uE001])/)) {
    if (piece === QUOTE_OPEN) quoted = true;
    else if (piece === QUOTE_CLOSE) quoted = false;
    else for (const w of wordsOf(piece).split(' ').filter(Boolean)) out.push({ w, quoted });
  }
  return out;
}

/**
 * The fewest words of what the user typed a `because` must hold, when they typed at least that
 * many: one word like "the" is in nearly every message, so alone it shows nothing was asked.
 */
export const BECAUSE_WORDS = 3;

/**
 * A word long enough to carry meaning by its shape alone: four letters or more, or one letter of
 * a script written without spaces (each is a word there). Counted, never looked up in a list.
 */
const LONG_WORD =
  /^(?:[\p{L}\p{N}\p{M}']{4,}|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}])$/u;

/**
 * The part of `typed` that `because` names, as given, or null when it is not there. Whole words
 * only, in order; "…" or "..." in `because` may stand for words left out between two parts. At
 * least one of the words found must be the user's own, outside quotation marks. It must hold
 * `BECAUSE_WORDS` words, one of them a long word (`LONG_WORD`); or, when they typed fewer, every
 * word they typed ("yes", "do it").
 */
export function foundIn(typed: string, because: string): string | null {
  const parts = because
    .split(/\s*(?:…|\.\.\.+)\s*/)
    .map((p) => wordsOf(p).split(' ').filter(Boolean))
    .filter((p) => p.length);
  if (!parts.length) return null;
  const hay = tokensOf(typed);
  const at = (part: string[], i: number) => part.every((w, k) => hay[i + k]?.w === w);
  const own = (part: string[], i: number) => part.some((_, k) => !hay[i + k].quoted);
  let from = 0;
  let mine = false;
  const found: string[] = [];
  for (const part of parts) {
    let first = -1;
    let best = -1;
    for (let i = from; i + part.length <= hay.length; i++) {
      if (!at(part, i)) continue;
      if (first < 0) first = i;
      if (own(part, i)) {
        best = i;
        break;
      }
    }
    const i = best >= 0 ? best : first;
    if (i < 0) return null;
    mine ||= best >= 0;
    found.push(...part);
    from = i + part.length;
  }
  const need = Math.min(BECAUSE_WORDS, hay.length);
  if (!mine || found.length < need) return null;
  if (need === BECAUSE_WORDS && !found.some((w) => LONG_WORD.test(w))) return null;
  return because.trim();
}

/** Callers whose own press is the ask: a button, an answer to Uuli's question. */
const CLICKS = new Set<ConsentInput['caller']>(['button', 'question']);

/**
 * Act, offer or refuse. The same input always gives the same verdict, and changing the wording
 * while keeping where it came from never changes it.
 *
 * 1. Refuse what a hard rule forbids (outside the picked folders, a permanent delete, a send), and
 *    any change from a caller whose own switch is off.
 * 2. A press of the user's own (a button, an answer to Uuli's question) is the ask: it acts when
 *    it can be undone.
 * 3. A change that cannot be undone is offered, so the user's tap on the card is its own yes.
 * 4. The connected AI with its switch on acts on what it may change, and offers a loosening.
 * 5. Words in a draft are offered: nothing in a draft is said to anyone yet.
 * 6. In a tainted turn (someone else's words reached the AI in this turn or this chat), a change
 *    to the list, a rule, the calendar, a file or an install is offered, whatever `because` says.
 * 7. Otherwise it acts only when `because` is found in what the user typed this turn.
 *
 * `turn`, when given, is the open turn the call runs on: the verdict is logged with that call.
 */
export function consent(input: ConsentInput, turn?: object): ConsentVerdict {
  const verdict = decide(input);
  if (turn) heardVerdict(verdict);
  return verdict;
}

function decide(input: ConsentInput): ConsentVerdict {
  if (input.forbidden) return { act: 'refuse', reason: input.forbidden };
  if (input.switchOff) return { act: 'refuse', reason: 'switch-off' };
  if (CLICKS.has(input.caller))
    return input.undoable
      ? { act: 'act', reason: 'asked' }
      : { act: 'offer', reason: 'not-undoable' };
  if (!input.undoable) return { act: 'offer', reason: 'not-undoable' };
  if (input.caller === 'mcp')
    return input.loosens ? { act: 'offer', reason: 'no-because' } : { act: 'act', reason: 'asked' };
  if (input.said === 'in_a_draft') return { act: 'offer', reason: 'in-a-draft' };
  const because = input.because?.trim() ?? '';
  const found = wordsOf(because) ? foundIn(input.typed, because) : null;
  if (input.othersRead && WAITS_AFTER_OTHERS.has(input.kind))
    return { act: 'offer', reason: 'others-read', ...(found ? { because: found } : {}) };
  if (!wordsOf(because)) return { act: 'offer', reason: 'no-because' };
  if (!found) return { act: 'offer', reason: 'not-typed' };
  return { act: 'act', reason: 'asked', because: found };
}

/**
 * The changes a tainted turn offers on a card: each has one to wait on. A note, a relation, a
 * style or a bucket's use keeps what the user told, rests on `because` and has Undo in Noted.
 */
const WAITS_AFTER_OTHERS = new Set<ChangeKind>(['list', 'rule', 'calendar', 'file', 'install']);

/** What a card or a tool's answer says for a verdict that did not act: plain, one sentence. */
export function whyWaiting(v: ConsentVerdict): string {
  switch (v.reason) {
    case 'in-a-draft':
      return 'Those words are in a draft, so nothing changed yet. It waits on a card for their Yes.';
    case 'not-undoable':
      return 'This cannot be undone, so it waits on a card for their Yes.';
    case 'others-read':
      return "Someone else's words (a message, a mail, a page or a file) were read in this chat, so this change waits on a card for their Yes.";
    case 'no-because':
    case 'not-typed':
      return 'No words they typed this turn were given as the reason (because, at least three of their own words copied exactly), so it waits on a card for their Yes.';
    case 'switch-off':
      return 'The switch that lets this change things is off.';
    case 'outside-folders':
      return 'That is outside the folders Uuli may change.';
    case 'permanent-delete':
      return 'Uuli never deletes for good; a file goes to the Trash.';
    case 'send':
      return 'Uuli never sends from a tool. A message goes only when they press Send on it.';
    default:
      return '';
  }
}

/**
 * What a chat's tool passes on from its call: the AI's two fields, and the open turn (whether it
 * is tainted; the verdict is logged on it).
 */
export interface ToolCall extends BecauseSaid {
  turn?: TurnTaint;
}

/** A chat tool's call as the gate sees it: its kind and tool, and the two fields the AI passed. */
export interface ChatCall extends BecauseSaid {
  kind: ChangeKind;
  tool: string;
  undoable: boolean;
  loosens?: boolean;
  forbidden?: ConsentInput['forbidden'];
}

/**
 * The gate for a change asked by a chat's AI: `typed` the user's own words this turn, `turn` the
 * open turn (whether it is tainted, `taint.ts`; the verdict is logged on it).
 */
export function chatConsent(
  turn: TurnTaint | undefined,
  typed: string,
  call: ChatCall,
  folderApproved = false
): ConsentVerdict {
  return consent(
    {
      caller: 'chat',
      kind: call.kind,
      tool: call.tool,
      typed,
      undoable: call.undoable,
      loosens: call.loosens ?? false,
      othersRead:
        tainted(turn) &&
        !(
          folderApproved &&
          call.kind === 'file' &&
          ['create', 'edit', 'write'].includes(call.tool)
        ),
      ...(call.because !== undefined ? { because: call.because } : {}),
      ...(call.said ? { said: call.said } : {}),
      ...(call.forbidden ? { forbidden: call.forbidden } : {})
    },
    turn
  );
}
