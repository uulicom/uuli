// "Show what each chat turn saw (debug)": the switch, one trace file per answer on this Mac, and
// the trace built from what the turn already decided. It changes nothing that is sent.
// docs/decisions/2026-12-09_a-chat-turn-shows-what-it-saw.md
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { memory, uuliHome } from '@uuli/memory';
import type {
  CutLine,
  Duplicate,
  HeldLine,
  ToolCallTrace,
  TracedCall,
  TurnTrace
} from '#lib/chats/turn-trace.ts';
import { MASKED, standInText, type HeldThing } from '../gate/stand-ins.ts';
import type { Part } from '../gate/types.ts';
import { HEADINGS } from '../recall/prompt.ts';
import type { RecallTrace } from '../recall/trace.ts';

const SETTING = 'chat-debug';

/** Development only: the built app (UULI_APP=1) has no debug switch and keeps no trace. */
export const chatDebugAvailable = (): boolean => process.env.UULI_APP !== '1';

/** The debug switch, off unless turned on, and always off in the built app. */
export async function chatDebugOn(): Promise<boolean> {
  if (!chatDebugAvailable()) return false;
  return (await (await memory()).getSetting<{ on: boolean }>(SETTING))?.on ?? false;
}

export async function setChatDebug(on: boolean): Promise<void> {
  await (await memory()).setSetting(SETTING, { on });
}

/** Where the traces live: beside memory, one folder per chat, one file per answer. */
export const tracesDir = (): string => join(uuliHome(), 'debug', 'turns');

/** A chat or message id as Uuli makes them, so an id from a request can never name another path. */
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fileOf(chat: string, message: string): string | null {
  return ID.test(chat) && ID.test(message) ? join(tracesDir(), chat, `${message}.json`) : null;
}

/** Keeps one answer's trace, readable by this user alone. Throws when it cannot be written. */
export async function writeTrace(chat: string, message: string, trace: TurnTrace): Promise<void> {
  const file = fileOf(chat, message);
  if (!file) throw new Error('A chat trace needs a chat id and a message id');
  await mkdir(join(tracesDir(), chat), { recursive: true, mode: 0o700 });
  await writeFile(file, JSON.stringify(trace), { mode: 0o600 });
}

/** One answer's trace, or null when there is none or the ids are not Uuli's. */
export async function readTrace(chat: string, message: string): Promise<TurnTrace | null> {
  const file = fileOf(chat, message);
  if (!file) return null;
  try {
    return JSON.parse(await readFile(file, 'utf8')) as TurnTrace;
  } catch (e) {
    // A missing file is a turn answered while the switch was off.
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

/** Removes every trace. */
export async function clearTraces(): Promise<void> {
  await rm(tracesDir(), { recursive: true, force: true });
}

/** Removes the traces of the chats named, once they are deleted. Never throws: it says. */
export async function removeChatTraces(chats: readonly string[]): Promise<void> {
  for (const chat of chats.filter((c) => ID.test(c)))
    await rm(join(tracesDir(), chat), { recursive: true, force: true }).catch((e: unknown) =>
      console.error("uuli: could not remove a deleted chat's debug traces", e)
    );
}

/** The words of each line in some request parts, headings included, as they are before sealing. */
export function partTexts(parts: Part[]): string[] {
  return parts.flatMap((p): string[] => {
    if (typeof p === 'string') return [p];
    if ('lines' in p)
      return [
        ...(p.heading ? [p.heading] : []),
        ...p.lines.map((l) => (typeof l === 'string' ? l : l.text))
      ];
    if ('passages' in p)
      return [...(p.heading ? [p.heading] : []), ...p.passages.map((x) => x.passage)];
    // Before `passage`: someone's words may carry `passage: true` too.
    if ('theirs' in p) return [p.theirs];
    if ('passage' in p) return [p.passage];
    return [p.yours];
  });
}

/** The characters of some request parts, before sealing: an estimate of what they send. */
export const partChars = (parts: Part[]): number =>
  partTexts(parts).reduce((n, t) => n + t.length, 0);

/** Below this, two lines that read the same are not worth naming. */
const DUPLICATE_MIN = 24;

const normal = (t: string) =>
  t
    .replace(/^\[\d+\]\s*/, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** The same thing sent from two places in one turn: one ref id, or the same words. */
export function duplicatesIn(
  lines: { place: string; text: string; refs?: string[] }[]
): Duplicate[] {
  const by = (kind: Duplicate['by'], keyOf: (l: (typeof lines)[number]) => string[]) => {
    const places = new Map<string, Set<string>>();
    for (const l of lines)
      for (const key of keyOf(l)) places.set(key, (places.get(key) ?? new Set()).add(l.place));
    return [...places]
      .filter(([, p]) => p.size > 1)
      .map(([key, p]): Duplicate => ({ by: kind, key, places: [...p] }));
  };
  return [
    ...by('id', (l) => l.refs ?? []),
    ...by('text', (l) => {
      const t = normal(l.text);
      return t.length >= DUPLICATE_MIN ? [t] : [];
    })
  ];
}

/**
 * The conversation lines `recentTurns` dropped or shortened from `history`. Both lists are oldest
 * first, `kept` in `history`'s order, each kept text a start of its own.
 */
export function historyCuts({
  history,
  kept
}: {
  history: { role: string; text: string }[];
  kept: { role: string; text: string }[];
}): CutLine[] {
  const cut: CutLine[] = [];
  let j = kept.length - 1;
  for (let i = history.length - 1; i >= 0; i--) {
    const h = history[i];
    const k = kept[j];
    if (k && k.role === h.role && h.text.startsWith(k.text)) {
      if (k.text.length < h.text.length)
        cut.push({ text: h.text.slice(k.text.length), section: 'conversation', why: 'history' });
      j--;
    } else cut.push({ text: h.text, section: 'conversation', why: 'history' });
  }
  return cut.reverse();
}

/** A chat prompt's parts by kind, before sealing, for the trace's counts. */
export interface PromptParts {
  background: Part[];
  history: Part[];
  otherChats: Part[];
}

/**
 * Where a turn's stand-ins came from after recall's: each made from index `at` on, up to the next
 * mark, is that section's. Recall's own held lines are in its trace. Sealing the prompt masks codes,
 * numbers and links in any part, under the `conversation` mark: `turnTrace` places those by part.
 */
export interface HeldFrom {
  at: number;
  section: 'other-chats' | 'conversation' | 'tools';
}

/** What a turn gives the trace beside recall's own: each piece as `ask.ts` already holds it. */
export interface TurnFacts {
  chat: string;
  at: Date;
  question: string;
  recall: RecallTrace | undefined;
  parts: PromptParts;
  /** Every step the turn ran, in order (`ai/call-log.ts`). */
  calls: TracedCall[];
  /** Every stand-in the turn's gate made, in order: recall's first. */
  standIns: readonly HeldThing[];
  /** Where the stand-ins after recall's came from. */
  heldFrom: readonly HeldFrom[];
  /** Every numbered line the answer could cite, the read tools' included. */
  evidence: { n: number; text: string; cite: string; refs?: string[] }[];
  historyCut: CutLine[];
  tools: ToolCallTrace[];
  used: readonly number[];
  /** What the note tool kept from the user's message. */
  noted: string[];
}

const SECTION_OF_HEADING = new Map<string, string>(
  Object.entries(HEADINGS).map(([section, heading]) => [heading, section])
);

/**
 * Each prompt part's words before sealing, with its section, in the order the gate seals them:
 * recall's sections by heading, then the user's other chats, then this chat's earlier turns.
 */
function placesOf(parts: PromptParts): { section: string | undefined; words: string[] }[] {
  // Only a section's first block carries its heading; the fenced words after it are that section's.
  let section: string | undefined;
  return [
    ...parts.background.map((p) => {
      if (typeof p !== 'string' && 'heading' in p && p.heading)
        section = SECTION_OF_HEADING.get(p.heading);
      return { section, words: partTexts([p]) };
    }),
    ...parts.otherChats.map((p) => ({ section: 'other-chats', words: partTexts([p]) })),
    ...parts.history.map((p) => ({ section: 'conversation', words: partTexts([p]) }))
  ];
}

/** One turn's trace; `message` is set once the answer is kept. */
export function turnTrace(t: TurnFacts): TurnTrace {
  const used = new Set(t.used);
  const sections = (t.recall?.sections ?? []).map((s) => ({
    ...s,
    lines: s.lines.map((l) =>
      l.n !== undefined && used.has(l.n) ? { ...l, used: true as const } : l
    )
  }));
  const places = placesOf(t.parts);
  // A run masked while sealing was made at the first part holding its words: one stand-in per words.
  const maskedIn = (real: string) =>
    places.find((p) => p.section && p.words.some((w) => w.includes(real)))?.section;
  const later = t.standIns.flatMap((thing, i): HeldLine[] => {
    // Marks share an index when nothing was held between them: the last one is where it came from.
    const from = t.heldFrom.findLast((f) => f.at <= i);
    const sealed = from?.section === 'conversation' && thing.category === MASKED;
    return from
      ? [
          {
            text: thing.real,
            section: (sealed && maskedIn(thing.real)) || from.section,
            category: thing.category,
            went: 'stand-in',
            standIn: standInText(thing)
          }
        ]
      : [];
  });
  return {
    chat: t.chat,
    message: '',
    at: t.at.toISOString(),
    question: t.question,
    parts: {
      background: partChars(t.parts.background),
      history: partChars(t.parts.history),
      otherChats: partChars(t.parts.otherChats),
      question: t.question.length
    },
    pools: t.recall?.pools ?? [],
    sections,
    cut: [...(t.recall?.cut ?? []), ...t.historyCut],
    held: [...(t.recall?.held ?? []), ...later],
    duplicates: duplicatesIn([
      ...t.evidence.map((e) => ({
        place: e.cite,
        text: e.text,
        ...(e.refs ? { refs: e.refs } : {})
      })),
      ...partTexts(t.parts.otherChats).map((text) => ({ place: 'other-chats', text }))
    ]),
    tools: t.tools,
    used: [...t.used],
    noted: t.noted,
    calls: t.calls
  };
}
