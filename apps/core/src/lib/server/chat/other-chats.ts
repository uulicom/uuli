// What was said in the user's other chats with Uuli, for a chat's AI: what is settled in one chat
// counts in every later one (eval 11, gap 3.2). Before this, a chat's AI saw only its own turns and
// what made a Noted line. A choice made while drafting ("marigold for the mandap"), a move told in
// one chat ("Marco moved Ostra to Monday"), and the steps Uuli gave in another were lost, and it
// said "I can't see the chat where I said that".
//
// Read on this Mac from `chat_messages`: the user's own lines and the pieces of Uuli's answers
// nearest the question, from chats of the last `OTHER_CHATS.days` days, each stamped with when it
// was said, oldest first, so the newest word reads last. They go judged line by line, as the
// conversation is (`conversationPart`): the user's lines as theirs, by their own rules only, and a
// held sentence as a stand-in. Uuli's words there are its own and not a source of facts.
// Decision: docs/decisions/2026-12-08_what-is-settled-in-one-chat-counts-in-every-chat.md.
import { DAY_MS } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { embed, similarity } from '@uuli/models';
import type { Gate } from '../gate/index.ts';
import type { Part } from '../gate/types.ts';
import { standing } from '../truth/now.ts';
import { conversationPart, sentencePieces, type HeardTurn } from './history.ts';
import { whenSaid } from './when-said.ts';

/** How far back, how much, and how near a line must be to come. */
export const OTHER_CHATS = {
  /** Chats with a line in the last this many days. */
  days: 14,
  /** The most lines read, newest first. */
  read: 600,
  /** The most of the user's own lines sent. */
  mine: 10,
  /** The most pieces of Uuli's answers sent. */
  uuli: 8,
  /** How long one of their lines may be. */
  mineChars: 400,
  /** How long one piece of Uuli's may be. */
  uuliChars: 300,
  /** All of it together. */
  chars: 4_500,
  /** A line of theirs shorter than this ("OK, Monday it is") brings the start of Uuli's line before. */
  short: 80
} as const;

/** The heading the lines go under. */
export const OTHER_CHATS_HEADING = 'From their other chats with Uuli, oldest first';

/** How the system prompt says to use them. */
export const OTHER_CHATS_RULE = `Lines under "${OTHER_CHATS_HEADING}" are from the user's earlier chats with you, each with when it was said. What they said, chose, agreed or changed there counts here as much as in this chat, and their newest word wins over an older line, a message, a list item's first wording or the calendar. Your own words there are not a source of facts, but you may say what you told them there. Never say you cannot see another chat: when what they quote is in none of those lines or this conversation, say Uuli cannot find where that was said just now, then answer from the lines you have.`;

/** One line said in another chat, ready to judge and send. */
interface Unit {
  chat: string;
  role: 'you' | 'uuli';
  text: string;
  at: Date;
  /** Its place in the chat, so a chat's lines keep their order. */
  seq: number;
  /** For a short line of theirs: the start of Uuli's line before it. */
  before?: Unit;
}

interface Row {
  id: string;
  chat_id: string;
  role: 'you' | 'uuli';
  text: string;
  created_at: string | Date;
  /** What the line's notes kept: a told line's id is its handle (`you:...`). */
  noted: { id?: string }[] | null;
}

/** A line cut to `max` characters at a word. */
function cut(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const at = flat.lastIndexOf(' ', max - 1);
  return `${flat.slice(0, at > max * 0.6 ? at : max - 1).trimEnd()}…`;
}

/**
 * The pieces of one of Uuli's answers worth matching on their own: its lines, each line's
 * sentences, without headings, Used lines or bits too short to say anything.
 */
export function answerPieces(text: string): string[] {
  return text
    .split('\n')
    .map((l) =>
      l
        .replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '')
        .replace(/\*\*/g, '')
        .trim()
    )
    .filter((l) => l && !/^used\s*:/i.test(l) && !/^#+\s/.test(l))
    .flatMap((l) => sentencePieces(l).map((s) => s.trim()))
    .filter((s) => s.length >= 20 && !/:$/.test(s));
}

/**
 * The lines of other chats, newest first: every chat but `chat`, said since `OTHER_CHATS.days`
 * before `now` and not after it, never a failed turn.
 */
async function recentLines(chat: string | null, now: Date): Promise<Row[]> {
  const db = (await memory()).db;
  const since = new Date(now.getTime() - OTHER_CHATS.days * DAY_MS).toISOString();
  return (
    await db.query<Row>(
      `select id, chat_id, role, text, created_at, noted from chat_messages
        where ($1::text is null or chat_id <> $1) and not failed
          and created_at >= $2 and created_at <= $3 and role in ('you', 'uuli')
        order by created_at desc limit ${OTHER_CHATS.read}`,
      [chat, since, now.toISOString()]
    )
  ).rows;
}

/**
 * The lines whose notes all still stand: a line whose told line the user since edited or removed
 * says what they took back, so it no longer comes (Memory's Edit and Remove reach every chat).
 */
export async function stillSaid<R extends Pick<Row, 'noted'>>(rows: R[]): Promise<R[]> {
  const handles = [
    ...new Set(
      rows.flatMap((r) => (r.noted ?? []).flatMap((n) => (n?.id?.startsWith('you:') ? [n.id] : [])))
    )
  ];
  if (!handles.length) return rows;
  const stands = new Set(
    (await standing({ handles, sources: ['you'] })).flatMap((c) => (c.handle ? [c.handle] : []))
  );
  return rows.filter((r) =>
    (r.noted ?? []).every((n) => !n?.id?.startsWith('you:') || stands.has(n.id))
  );
}

/** Each chat's lines as units: theirs whole, Uuli's in pieces. */
function unitsOf(rows: Row[]): { mine: Unit[]; uuli: Unit[] } {
  const mine: Unit[] = [];
  const uuli: Unit[] = [];
  const byChat = new Map<string, Row[]>();
  for (const r of rows) byChat.set(r.chat_id, [...(byChat.get(r.chat_id) ?? []), r]);
  for (const [chat, list] of byChat) {
    const ordered = [...list].sort(
      (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
    );
    let seq = 0;
    let last: Unit | undefined;
    for (const r of ordered) {
      const at = new Date(r.created_at);
      if (r.role === 'you') {
        const text = cut(r.text, OTHER_CHATS.mineChars);
        if (!text) continue;
        const short = text.length < OTHER_CHATS.short && last;
        mine.push({ chat, role: 'you', text, at, seq: seq++, ...(short ? { before: last } : {}) });
        last = undefined;
      } else {
        const pieces = answerPieces(r.text).map((p) => cut(p, OTHER_CHATS.uuliChars));
        pieces.forEach((text) => uuli.push({ chat, role: 'uuli', text, at, seq: seq++ }));
        // What a short reply of theirs answers: the end of Uuli's line before it, where it asked.
        const end = pieces.at(-1);
        last = end ? { chat, role: 'uuli', text: end, at, seq: seq - 1 } : undefined;
      }
    }
  }
  return { mine, uuli };
}

/** Small words that say nothing of what a line is about. */
const PLAIN = new Set(
  'about after again also before being could does doing from have here into just like make more much need only over said should some that than their them then there these they this those very want were what when where which while will with would your'.split(
    ' '
  )
);

/** A line's own words: lower case, four letters or more, not small words. */
export const ownWordsOf = (text: string): Set<string> =>
  new Set(
    (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(
      (w) => w.length >= 4 && !PLAIN.has(w)
    )
  );

/**
 * What each word a line shares with the question adds: a rare one (in at most `RARE_IN` lines,
 * "inhaler") more than a common one ("trip"), up to `SHARED_MAX`. The small embedding model
 * often ranks a short line that names the very thing asked below a longer, vaguer one.
 */
const SHARED = { rare: 0.1, common: 0.04 } as const;
const SHARED_MAX = 0.2;
const RARE_IN = 3;

/**
 * The `n` units nearest any of `asked`, nearest first: meaning, then each word the line shares
 * with what was asked, then a lean toward the newest.
 */
function nearest(
  units: Unit[],
  vectors: number[][],
  asked: { vectors: number[][]; words: Set<string> },
  n: number,
  now: Date
) {
  const words = units.map((u) => [...ownWordsOf(u.text)].filter((w) => asked.words.has(w)));
  const lines = new Map<string, number>();
  for (const ws of words) for (const w of ws) lines.set(w, (lines.get(w) ?? 0) + 1);
  return units
    .map((u, i) => {
      const near = Math.max(...asked.vectors.map((q) => similarity(q, vectors[i])));
      const shared = words[i].reduce(
        (sum, w) => sum + ((lines.get(w) ?? 0) <= RARE_IN ? SHARED.rare : SHARED.common),
        0
      );
      const age = (now.getTime() - u.at.getTime()) / (OTHER_CHATS.days * DAY_MS);
      return {
        u,
        score: near + Math.min(SHARED_MAX, shared) + 0.03 * (1 - Math.min(1, Math.max(0, age)))
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, n)
    .map((x) => x.u);
}

/** What leads a turn from another chat: when, and who said it. */
const leadOf = (u: Unit, now: Date): string =>
  u.role === 'you'
    ? `In another chat (${whenSaid(u.at, now)}), they said: `
    : `In another chat (${whenSaid(u.at, now)}), you (Uuli) said, not a source: `;

/** The units chosen, in one list: oldest chat first, each chat's lines in order, in the budget. */
export function laidOut(chosen: Unit[], now: Date): HeardTurn[] {
  const all = [...new Set(chosen.flatMap((u) => (u.before ? [u.before, u] : [u])))];
  // The same words twice (a piece and the line it was the end of) go once.
  const seen = new Set<string>();
  const once = all.filter((u) => {
    const key = `${u.chat}\u0000${u.role}\u0000${u.text}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const firstAt = new Map<string, number>();
  for (const u of once)
    firstAt.set(u.chat, Math.min(firstAt.get(u.chat) ?? Infinity, u.at.getTime()));
  once.sort(
    (a, b) =>
      firstAt.get(a.chat)! - firstAt.get(b.chat)! ||
      a.chat.localeCompare(b.chat) ||
      a.at.getTime() - b.at.getTime() ||
      a.seq - b.seq
  );
  // In the budget: the oldest goes first when there is too much, so the newest word stays.
  let total = once.reduce((n, u) => n + u.text.length, 0);
  while (total > OTHER_CHATS.chars && once.length) {
    const oldest = once.reduce((a, b) => (b.at.getTime() < a.at.getTime() ? b : a));
    once.splice(once.indexOf(oldest), 1);
    total -= oldest.text.length;
  }
  return once.map((u) => ({ role: u.role, text: u.text, lead: leadOf(u, now) }));
}

/** What `otherChats` gives: the prompt part, and the user's own lines in it for the checks. */
export interface OtherChats {
  parts: Part[];
  /** Their own lines from other chats, newest first, as the answer check reads what they said. */
  said: string[];
  /**
   * One of Uuli's answers from another chat is among them: it may carry someone else's words, so
   * the turn counts as tainted (`live/taint.ts`).
   */
  uuli?: true;
}

/**
 * The lines of the user's other recent chats nearest the question and their earlier lines here,
 * judged by `gate` like the conversation, under `OTHER_CHATS_HEADING`. Empty when there are none
 * or meaning cannot be read. Never throws: a chat answers without them.
 */
export async function otherChats(opts: {
  chat: string | null;
  question: string;
  /** Their earlier lines in this chat, newest first. */
  earlier: readonly string[];
  now: Date;
  gate: Gate<'chat'>;
}): Promise<OtherChats> {
  const none: OtherChats = { parts: [], said: [] };
  try {
    const rows = await stillSaid(await recentLines(opts.chat, opts.now));
    if (!rows.length) return none;
    const { mine, uuli } = unitsOf(rows);
    const asked = [opts.question, ...opts.earlier.slice(0, 2)].filter((t) => t.trim());
    const units = [...mine, ...uuli];
    const vectors = await embed([...asked, ...units.map((u) => u.text)]).catch(() => null);
    if (!vectors) return none;
    const q = { vectors: vectors.slice(0, asked.length), words: ownWordsOf(asked.join(' ')) };
    const rest = vectors.slice(asked.length);
    const chosen = [
      ...nearest(mine, rest.slice(0, mine.length), q, OTHER_CHATS.mine, opts.now),
      ...nearest(uuli, rest.slice(mine.length), q, OTHER_CHATS.uuli, opts.now)
    ];
    const turns = laidOut(chosen, opts.now);
    if (!turns.length) return none;
    const parts = await conversationPart(turns, opts.gate, OTHER_CHATS_HEADING);
    const said = turns
      .filter((t) => t.role === 'you')
      .map((t) => t.text)
      .reverse();
    return { parts, said, ...(turns.some((t) => t.role !== 'you') ? { uuli: true as const } : {}) };
  } catch (e) {
    console.error('uuli: what was said in other chats could not be read', e);
    return none;
  }
}
