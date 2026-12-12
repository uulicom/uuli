// The find search: moments and open list items nearest a question in meaning, not by day. Each
// line is built through the caller's gate: the user's own words (what they sent, by the store's
// `from_me`) go fenced after "You:"; someone else's only where the exit fences them and message
// text is on.
import { dayOf, type Day } from '@uuli/contract';
import { memory, momentText, searchMoments, type FoundMoment } from '@uuli/memory';
import { embed, similarity } from '@uuli/models';
import { RELEVANT, searchScore, searchWords, type ItemFound } from '../kept-search.ts';
import { yourWords } from '#lib/keepers/types.ts';
import { EXITS, type Gate } from '../gate/index.ts';
import type { Part } from '../gate/types.ts';
import { titleIsUsersOwn } from '../watch/context.ts';
import { sayable } from '../watch/moment.ts';
import { listRows } from '../truth/list.ts';
import type { Keeper } from '../watch/keepers.ts';

/** The most moments a find search gives. */
export const FIND_MOMENTS = 8;

/** The most open list items a find search gives. */
export const FIND_KEEPERS = 4;

/** The most characters of one line's words that go, cut after the gate judged them whole. */
const FIND_WORDS = 400;

/** The open list items a find search reads; a list longer than this is not a list being kept. */
const LIST_READ = 400;

/** The heading the found lines go under, apart from the packed evidence. */
export const FIND_HEADING = 'Found by meaning, nearest the question first';

/** One thing a find search found, as its exit may carry it. */
export interface FoundLine {
  key?: string;
  score?: number;
  /** The moment's kind (`message`, `visit`, `focus`...), or `list` for an open list item. */
  kind: string;
  /** Who it is with or from, as the gate names them; null for no one. */
  who: string | null;
  /** The user day it happened on; for a list item, the day Uuli kept it. */
  day: Day;
  /** What it was, with no one's message words. */
  text: string;
  /** Words someone wrote, each fenced as it leaves. A list item may carry a title and a reply. */
  words: FoundWords[];
}

/** Words on a found line, and whose they are. */
interface FoundWords {
  whose: 'yours' | 'theirs';
  text: string;
}

/** What one search may carry, read once from the gate and the caller. */
interface Reach {
  gate: Gate;
  /** Whether someone else's words may go: the caller asked with text, and the exit fences them. */
  theirs: boolean;
}

/** Words as the exit may carry them (none or one): the user's always, others' only fenced. */
function wordsFor(text: string | null, fromMe: boolean, r: Reach): FoundWords[] {
  if (!text?.trim()) return [];
  const whose = fromMe ? 'yours' : 'theirs';
  if (whose === 'theirs' && !r.theirs) return [];
  return [{ whose, text: text.slice(0, FIND_WORDS) }];
}

const dayAt = (at: Date | string): Day => dayOf(new Date(at));

/** One found moment as a line, the way the day block shows its kind; null where it may not go. */
function momentLine(m: FoundMoment, r: Reach): FoundLine | null {
  const who = m.who ? r.gate.name(m.who) : null;
  const line = (text: string, words: FoundWords[] = []): FoundLine => ({
    kind: m.kind,
    who,
    day: dayAt(m.at),
    text,
    words
  });
  switch (m.kind) {
    case 'message':
    case 'alert':
      return line(
        `${m.kind === 'alert' ? 'An alert' : m.from_me ? 'A message you sent' : 'A message'} in ${m.app ?? 'a chat app'}`,
        wordsFor(m.detail, m.from_me, r)
      );
    case 'visit':
      return line(`Page: ${m.title} [${m.detail ?? ''}]`);
    case 'file':
      return line(`File changed: ${m.title}`);
    case 'agent':
      return line(m.title);
    case 'focus': {
      // Window titles can be someone else's words (a mail subject), so they go only where theirs do.
      const windows = r.theirs && m.detail ? ` (in front: ${m.detail})` : '';
      return line(`${m.app ?? m.title} for ${Math.round(m.minutes ?? 0)} min${windows}`);
    }
    case 'event':
      return r.theirs || r.gate.calendar ? line(`Calendar: ${m.title}`) : null;
    default:
      return null;
  }
}

/** The open list items nearest the question, held ones left out and counted. */
async function nearestKeepers(vector: number[]) {
  // The open list as the truth layer holds it.
  const open: Keeper[] = (await listRows({ status: 'open' })).slice(0, LIST_READ);
  const texts = open.map((k) => `${k.title}\n${k.detail ?? ''}`.trim());
  const vectors = await embed(texts);
  const nearest = open
    .map((k, i) => ({
      k,
      text: texts[i],
      vector: vectors[i],
      score: similarity(vector, vectors[i])
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, FIND_KEEPERS);
  return nearest;
}

async function keeperLines(vector: number[], r: Reach, listed?: ItemFound[]): Promise<FoundLine[]> {
  const candidates: { k: Keeper; score: number; text: string; vector?: number[] }[] = listed
    ? listed.slice(0, FIND_KEEPERS).map(({ item: k, score }) => ({
        k,
        score,
        text: [k.title, k.detail, k.reply].filter(Boolean).join(' ')
      }))
    : await nearestKeepers(vector);
  const kept = await r.gate.keep(candidates);
  // A title the user wrote goes in the line; anyone else's only fenced, as recall's list sends it.
  return kept.map(({ k, score }) => {
    const own = titleIsUsersOwn(k);
    return {
      ...(listed ? { score, key: `list:${k.id}` } : {}),
      kind: 'list',
      who: k.who ? r.gate.name(k.who) : null,
      day: dayAt(k.added),
      text: `${own ? k.title : 'A list item'} (${k.kind}, ${k.status})`,
      words: [...(own ? [] : wordsFor(k.title, false, r)), ...wordsFor(yourWords(k), true, r)]
    };
  });
}

/**
 * The moments (up to `now`) and open list items nearest `question`, as lines the exit may carry.
 * Each passes `gate.keep` on its whole words before any cut. Others' words need `withText`.
 */
export async function findLines(
  question: string,
  opts: {
    gate: Gate;
    now: Date;
    withText: boolean;
    search?: { vector: number[] | null; listed: ItemFound[] };
  }
): Promise<FoundLine[]> {
  if (!question.trim()) return [];
  const r: Reach = {
    gate: opts.gate,
    theirs: opts.withText && EXITS[opts.gate.exit].theirs === 'fence'
  };
  const vector = opts.search ? opts.search.vector : (await embed([question], { query: true }))[0];
  if (!vector) return [];
  const words = opts.search ? searchWords(question) : undefined;
  const db = (await memory()).db;
  const near = await searchMoments(db, vector, { limit: FIND_MOMENTS, before: opts.now });
  const kept = await opts.gate.keep(
    near
      .map((m) => ({
        m,
        text: momentText(m),
        vector: m.embedding,
        score: words
          ? searchScore(words, [momentText(m), m.who].join(' '), m.score, RELEVANT)
          : m.score
      }))
      .filter((hit) => !words || hit.score > 0)
  );
  const moments = kept.flatMap(({ m, score }) => {
    const line = momentLine({ ...m, ...sayable(m) }, r);
    return line ? [{ ...line, ...(words ? { score, key: `moment:${m.id}` } : {}) }] : [];
  });
  return [...moments, ...(await keeperLines(vector, r, opts.search?.listed))];
}

/** When the talk a question asks about was: the newest nearby message's time. Nothing is sent. */
export async function talkAt(vector: number[], now: Date): Promise<Date | null> {
  const db = (await memory()).db;
  const near = await searchMoments(db, vector, { limit: FIND_MOMENTS, before: now });
  const times = near.filter((m) => m.kind === 'message').map((m) => new Date(m.at).getTime());
  return times.length ? new Date(Math.max(...times)) : null;
}

/** The found lines as their own prompt part, outside the packed budget, words fenced. */
export function findPart(lines: FoundLine[]): Part[] {
  if (!lines.length) return [];
  return [
    `${FIND_HEADING}:`,
    ...lines.flatMap((l): Part[] => [
      { lines: [`- ${l.day}, ${l.text}${l.who ? ` (${l.who})` : ''}`] },
      ...l.words.map((w) => (w.whose === 'yours' ? { yours: w.text } : { theirs: w.text }))
    ])
  ];
}
