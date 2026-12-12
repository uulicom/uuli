// The conversation so far as a chat's AI reads it. Every line is judged again with the rules as
// they are now, as it leaves, but a held line is never dropped whole: only the sentence a rule
// holds becomes a stand-in, so the AI still sees its own earlier answer in this chat and can quote
// and change it. Before this, one held phrase dropped a whole earlier answer, and the AI said it
// could not see the chat it was in (docs/decisions/2026-12-08_a-chat-sees-its-own-earlier-answers.md).
import type { Gate } from '../gate/index.ts';
import { openMatcher } from '../gate/match.ts';
import type { OutboundLine, Part } from '../gate/types.ts';
import { maskRuns } from '../their-words.ts';

/** One line of a conversation: the user's, or Uuli's answer. */
export interface HeardTurn {
  role: 'you' | 'uuli';
  text: string;
  /** What starts the turn in place of `THEY_SAID` or `UULI_SAID` (another chat's turn says when). */
  lead?: string;
  /** The steps of the scam card under one of Uuli's answers, as the person sees them (`stepsOf`). */
  steps?: readonly string[];
}

/** What starts the lines of a scam card under an answer, so the AI reads its own card. */
export const CARD_STEPS = 'The card of steps under that answer:';

/** A turn's words, and under one of Uuli's answers the steps of its card, one a line. */
const wordsOf = (t: HeardTurn): string =>
  t.role === 'uuli' && t.steps?.length
    ? [t.text, CARD_STEPS, ...t.steps.map((s, i) => `${i + 1}. ${s}`)].join('\n')
    : t.text;

/** The heading the conversation goes under. */
export const CONVERSATION_HEADING = 'The conversation so far';
/** What starts each of the user's turns. */
export const THEY_SAID = 'They said: ';
/** What starts each of Uuli's turns: its own words, which are not a source of facts. */
export const UULI_SAID = 'You (Uuli) said, not a source: ';

/** A line as the gate judges it: the user's own words are theirs, judged by their own rules. */
interface Said {
  /** What starts the line ("They said: "), or nothing for a turn's later lines. */
  lead: string;
  body: string;
  mine: boolean;
}

const judged = (text: string, mine: boolean): OutboundLine => (mine ? { text, mine } : { text });

/** A line's sentences with the space after each, so they join back as they were written. */
export function sentencePieces(body: string): string[] {
  return body.split(/(?<=[.!?…:;])(?=\s)/).filter((s) => s !== '');
}

/**
 * The conversation as one prompt part, judged line by line. A held line is judged again sentence
 * by sentence: a held sentence goes as a stand-in (`Gate.standIn`, kind "note"), and the rest of
 * the line goes as written. When no single sentence is held, the line as a whole is what the rule
 * names, and it goes as one stand-in. Lines and sentences are first read with a matcher of their
 * own, which counts nothing, so the gate counts each held thing once, as its stand-in, and its
 * held line leaves them out (stand-ins say where something is). What goes is judged again by the
 * gate as it seals.
 */
export async function conversationPart(
  turns: HeardTurn[],
  gate: Gate<'chat'>,
  heading = CONVERSATION_HEADING
): Promise<Part[]> {
  if (!turns.length) return [];
  // Uuli's own earlier answer shows a masked code or long number in its real words on the user's
  // screen, so it is masked again here: what someone else wrote never reaches the AI by way of an
  // answer (docs/decisions/2026-12-09_a-masked-number-comes-back-to-you.md). Its links stay: the
  // user saw them, and a page's address is what reading it again needs. A scam card's steps go
  // as lines of the answer they sit under, masked and judged the same way.
  const lines: Said[] = turns.flatMap((t) =>
    wordsOf(t)
      .split('\n')
      .map((body, i) => ({
        lead: i === 0 ? (t.lead ?? (t.role === 'you' ? THEY_SAID : UULI_SAID)) : '',
        body: t.role === 'you' ? body : maskRuns(body, gate.mask, { links: false }),
        mine: t.role === 'you'
      }))
  );
  const said = (l: Said) => judged(l.lead + l.body, l.mine);
  const matcher = await openMatcher();
  const read = (xs: OutboundLine[]) =>
    matcher.holds(xs.map((x) => ({ text: x.text, ...(x.mine ? { mine: true } : {}) })));
  const lineHolds = await read(lines.map(said));
  const heldLines = lines.filter((l, i) => lineHolds[i] && l.body.trim());
  // Every held line's sentences, read in one go.
  const pieces = new Map(heldLines.map((l) => [l, sentencePieces(l.body)]));
  const all = heldLines.flatMap((l) => pieces.get(l)!.map((p) => judged(p.trim(), l.mine)));
  const pieceHolds = all.length ? await read(all) : [];
  const heldPiece = new Set(
    all.flatMap((p, i) => (pieceHolds[i] ? [`${p.mine ? 'm' : 'u'}\u0000${p.text}`] : []))
  );
  const out: OutboundLine[] = [];
  for (const l of lines) {
    const line = said(l);
    if (!pieces.has(l)) out.push(line);
    else
      out.push(
        ...(await unnamed(
          l,
          pieces.get(l)!,
          (t) => heldPiece.has(`${l.mine ? 'm' : 'u'}\u0000${t}`),
          gate,
          read
        ))
      );
  }
  return [{ heading, lines: out }];
}

/** A held line as the AI may read it: each held sentence a stand-in, the rest as written. */
async function unnamed(
  l: Said,
  pieces: string[],
  held: (sentence: string) => boolean,
  gate: Gate<'chat'>,
  read: (xs: OutboundLine[]) => Promise<unknown[]>
): Promise<OutboundLine[]> {
  // No one sentence is held: the line as a whole is what the rule names.
  if (!pieces.some((p) => held(p.trim()))) {
    const words = await gate.standIn(judged(l.body.trim(), l.mine), {
      kind: 'note',
      real: l.body.trim()
    });
    return [judged(l.lead + (words ?? l.body), l.mine)];
  }
  const parts: string[] = [];
  for (const p of pieces) {
    const text = p.trim();
    const space = p.slice(0, p.length - p.trimStart().length);
    const words = held(text)
      ? await gate.standIn(judged(text, l.mine), { kind: 'note', real: text })
      : null;
    parts.push(words === null ? p : space + words);
  }
  const rebuilt = judged(l.lead + parts.join(''), l.mine);
  if (!(await read([rebuilt]))[0]) return [rebuilt];
  // Still held as a whole once its held sentences are stand-ins: each sentence goes as its own
  // line, and the gate judges each as it seals.
  return parts
    .map((p, i) => judged((i === 0 ? l.lead : '') + p.trim(), l.mine))
    .filter((p) => p.text.trim() !== '');
}

/**
 * What the AI may do with its own earlier words in this chat: they are not a source of facts, but
 * a piece it wrote here is its own to change.
 */
export const EARLIER_ANSWERS_RULE = `Every turn under "${CONVERSATION_HEADING}" is this chat, your own earlier answers included. When they ask you to fix, shorten, change or redo something you wrote there (a draft, a note, a list), work from your own words there: quote them, cut them and rewrite them, and never ask them to paste it. A stand-in in your earlier words is something of theirs their settings keep from you: leave it out of the new version, or write its token where the piece still needs it.`;
