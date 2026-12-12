// An answer to the question a reveal line asks, as the reveal's AI gave it (`Observation.question`):
// Yes, No or their own words, kept as something the user told Uuli, through the same door as every
// told line, and bound to the line's claim by id, so every later chat, the panel and the MCP server
// hear it. No wording is read: the answer is kept beside the question, as the user gave it.
import type { RevealAsk } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { keepTold } from './you-told.ts';
import { removeTold } from './learned.ts';
import { answerLine, changeThatAdded, claimById, undoChange } from './truth/bind.ts';
import { toldHandle } from './truth/formed.ts';
import { standing } from './truth/now.ts';
import { deleteToldLines } from './truth/sweep.ts';

/** A reveal line the user answered: the told line it became, by its handle, and its words. */
export interface ClaimAnswer {
  id: string;
  words: string;
}

/** The longest told line kept, as every told line is kept. */
const MOST = 280;

/** The question the latest reveal's line on this claim asks, as its AI gave it, or null. */
async function questionOn(line: string): Promise<RevealAsk | null> {
  const reveal = await (await memory()).latestReveal();
  return reveal?.observations.find((o) => o.claimId === line)?.question ?? null;
}

/** An answer as the screen sends it: a button pressed, or their own words. */
export type LineAnswer = { button: 'yes' | 'no' } | { words: string };

/**
 * The answer kept as a told line: the question, then the button's Yes or No, or their own words as
 * they typed them. A button answers only a question that expects yes or no. Null when it answers
 * nothing.
 */
export function answerWords(question: RevealAsk, answer: LineAnswer): string | null {
  if ('button' in answer) {
    if (question.expects !== 'yes_no') return null;
    return `${question.text} ${answer.button === 'yes' ? 'Yes.' : 'No.'}`.slice(0, MOST);
  }
  const said = answer.words.replace(/\s+/g, ' ').trim();
  return said ? `${question.text} ${said}`.slice(0, MOST) : null;
}

/**
 * Keeps the answer to a reveal line's question as a told line, bound to the line's claim (`line`)
 * by id. The question is the one the reveal's AI gave that line. Null when the line has no standing
 * claim of the reveal's, asks nothing, or the answer is empty; `held` when their own rules keep it
 * out.
 */
export async function answerClaim(
  line: string,
  answer: LineAnswer
): Promise<ClaimAnswer | { held: string } | null> {
  const question = await questionOn(line);
  if (!question) return null;
  const held = await claimById(line);
  if (!held || held.source !== 'uuli.reveal') return null;
  if (held.status !== 'standing' && held.status !== 'contested') return null;
  const words = answerWords(question, answer);
  if (!words) return null;
  const said = 'button' in answer ? answer.button : answer.words.trim().slice(0, MOST);
  const kept = await keepTold(
    words,
    'told',
    { claim: question.text, line: held.id, answer: said },
    undefined,
    false
  );
  if ('held' in kept) return kept;
  // The answer is the user's claim, bound to the line's claim by id: the No button replaces it;
  // typed words answer it, whatever they say.
  const pressed = 'button' in answer ? { button: answer.button } : said;
  await answerLine(held.id, words, pressed, {
    handle: kept.handle,
    evidence: [kept.event]
  }).catch((e: unknown) => console.error('uuli: could not bind a reveal answer', e));
  return { id: kept.handle, words };
}

/** The latest reveal's lines the user answered, by observation id, while the told line stands. */
export async function revealAnswers(): Promise<Record<string, ClaimAnswer>> {
  const mem = await memory();
  const reveal = await mem.latestReveal();
  if (!reveal) return {};
  const byLine = new Map(
    reveal.observations.flatMap((o) => (o.claimId ? [[o.claimId, o.id] as const] : []))
  );
  const told = await mem.events({ sources: ['you'], kinds: ['told'] });
  const out: Record<string, ClaimAnswer> = {};
  // Oldest first, so a later answer to the same line wins.
  for (const e of [...told].sort((a, b) => a.seq - b.seq)) {
    const { line, words } = e.body as { line?: unknown; words?: unknown };
    const obs = typeof line === 'string' ? byLine.get(line) : undefined;
    if (!obs || typeof words !== 'string') continue;
    // While the answer stands as the user's claim (the truth layer, by its handle).
    const id = toldHandle(words);
    if ((await standing({ handles: [id] })).some((c) => c.source === 'you'))
      out[obs] = { id, words };
  }
  return out;
}

/**
 * Undo on an answer: the told line goes, with its event, and the action that bound it to the line
 * is undone, so a line "No" replaced stands again. False when it is gone already.
 */
export async function unanswer(id: string): Promise<boolean> {
  const answer = (await standing({ handles: [id] })).at(-1);
  const change = answer ? await changeThatAdded(answer.id) : null;
  if (!change) return (await removeTold([id])) === 'removed';
  await undoChange(change);
  // The undo left the answer's claim undone: it goes whole, with the events holding its words.
  await (await memory()).deleteEvents(await deleteToldLines([id]));
  return true;
}
