// Uuli's ideas: what it could take off the user's plate next, asked of their AI from who they are
// and what they are in the middle of. Home shows them one at a time. The AI decides what to
// suggest; code checks every number, id and switch it names, and nothing else.
// docs/decisions/2026-12-10_uuli-suggests-what-it-could-do-next.md
import { createHash } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import type { AccessChoice, ClaimId } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { fullTextAllowed } from './mcp-grants.ts';
import { sameProfile } from './chat-context.ts';
import {
  IDEA_KINDS,
  MAKE_PIECES,
  type MakePiece,
  IDEA_SWITCHES,
  type AsideHow,
  type IdeaKind,
  type IdeasView,
  type IdeaSwitch,
  type IdeaView
} from '#lib/ideas/types.ts';
import type { Words } from '../platform.ts';
import { afterRunState } from './after-run.ts';
import { callAi } from './ai/call.ts';
import { listCares } from './cares/store.ts';
import { openGate, type SealedRequest } from './gate/index.ts';
import type { Part } from './gate/types.ts';
import { contactNames, withContactNames } from './gate/names.ts';
import { lifeBuckets } from './life/store.ts';
import { carePicture, linesFor } from './picture/effects.ts';
import { markGuess } from './picture/guess.ts';
import { timeRead } from './timing.ts';
import { aheadLines } from './recall/ahead.ts';
import { slottedParts, TOLD_HEADING } from './recall/prompt.ts';
import { forgetsSoFar, inMirrorTurn } from './run-turn.ts';
import { summaryLines } from './think.ts';
import { todayLine } from './today.ts';
import { toldSection } from './told.ts';
import { heldByYou, standing } from './truth/now.ts';
import { keepersContext } from './watch/context.ts';
import { here } from './words.ts';

const SWITCH_NAME = Object.fromEntries(
  Object.entries(IDEA_SWITCHES).map(([name, key]) => [key, name])
) as Record<IdeaSwitch, string>;

/** The most ideas one look keeps. */
export const IDEAS_MAX = 6;
/** A look older than this is taken again when Home asks. */
export const IDEAS_EVERY_MS = 20 * 3_600_000;
/** A look that failed is not tried again for this long, so Home never asks the AI on every visit. */
const RETRY_MS = 30 * 60_000;
/** Not now hides an idea this long. */
export const LATER_MS = 7 * 24 * 3_600_000;
/** How far ahead "Coming up" reads. */
const AHEAD_DAYS = 60;

/** An idea as a look keeps it: what Home shows, and the reveal's claims it rests on. */
export interface Idea extends Omit<IdeaView, 'needsSaid'> {
  /** When one of these no longer stands, the idea leaves Home. */
  restsOn: ClaimId[];
}

/** What one look keeps (the `ideas` setting): the latest look only. */
interface Look {
  at: string;
  ideas: Idea[];
}

/** An idea the user answered, never offered again (the `ideas-aside` setting). */
interface Aside {
  id: string;
  title: string;
  how: AsideHow;
  at: string;
}
/** The newest answers kept: the AI is told them, so a long list costs every look. */
const ASIDE_KEPT = 60;

export const ideasSystem = (
  w: Words
): string => `You are Uuli. You know this person from their own ${w.computer}: what they do, read, search, make and plan, and when. Find the next things Uuli can help them get done. Not what is already due (their list covers that), but what would move their work or life forward most, given who they are and what they are in the middle of.

Rules:
1. Each idea is one Uuli can start today with one press, using only what is under "What Uuli can do for them". Give its start: the kind, and for a chat the exact words the chat opens with, written as the person would ask it. For Make something use kind "make", a listed "piece" and a short noun phrase in "topic" naming the subject and any reader. Leave out ask and needs. Uuli builds the request from the piece and topic. Only suggest drafts that can be completed here from what Uuli already knows. Never promise work in another app or service, including creating playlists, even as a chat.
2. Each idea rests on lines you are given. Give their numbers in "rests_on", and say in "why" why now, in one sentence with a number, a date or a name from those lines.
3. Look for: something half done they keep going back to; something they researched and never started; a chore they repeat by hand that Uuli could make once; a date coming that needs work before it; a cleanup with a clear size. Never a habit to judge, never a goal they have not shown.
4. Never an open item on their list, and never an idea under "Set aside": those are said. An idea may help with several list items at once: give their ids in "items".
5. An idea ends in a draft, a plan, a file, or a change the person approves. Never one that sends, posts, books, buys or contacts anyone.
6. Nothing about health, money, relationships, children or family unless the person raised it themselves, under "${TOLD_HEADING}" or on their list. Name how someone is related to them only in the words you are given.
7. If an idea needs a switch that is off, give it in "needs" exactly as listed. Never an idea whose ability is not listed.
8. A guess gets confidence "low", and its title asks it: "Want help planning the trip to Lisbon?"
9. What is under "${TOLD_HEADING}" is theirs, and true. Where it differs from anything else you are given, theirs wins.
10. Spread across the parts of their life: at most two ideas from one part. Give the part's id in "bucket".
11. "title": a verb first, at most nine words. "button": the start button's words, a verb first, at most four words ("Draft the brief"; for a guess, "Yes, plan it"). "uuli_does": one sentence, what Uuli makes and where it goes. "fact": the one number or date from the lines that makes this theirs, as "value" (at most 8 characters: "14", "7 weeks", "11 GB") and "label" (what it counts, at most 6 words). "minutes": the time it saves them, or leave it out if you cannot tell. Plain words, second person, no em-dashes, no hype.
12. Best first: what matters most to them soonest, then what saves the most time. Up to ${IDEAS_MAX}. Fewer is fine, and none is fine.`;

const SYSTEM = ideasSystem(here);

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['ideas'],
  properties: {
    ideas: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'button', 'why', 'uuli_does', 'start', 'rests_on', 'confidence'],
        properties: {
          title: { type: 'string' },
          button: { type: 'string' },
          why: { type: 'string' },
          uuli_does: { type: 'string' },
          fact: {
            type: 'object',
            additionalProperties: false,
            required: ['value', 'label'],
            properties: { value: { type: 'string' }, label: { type: 'string' } }
          },
          start: {
            type: 'object',
            additionalProperties: false,
            required: ['kind'],
            properties: {
              kind: { type: 'string', enum: [...IDEA_KINDS] },
              ask: { type: 'string' },
              piece: { type: 'string', enum: [...MAKE_PIECES] },
              topic: { type: 'string' }
            }
          },
          needs: { type: 'array', items: { type: 'string' } },
          bucket: { type: 'string' },
          rests_on: { type: 'array', items: { type: 'integer' } },
          items: { type: 'array', items: { type: 'string' } },
          minutes: { type: 'integer' },
          confidence: { type: 'string', enum: ['high', 'medium', 'low'] }
        }
      }
    }
  }
};

/** One idea as the AI wrote it. */
export interface Written {
  title: string;
  button?: string;
  why: string;
  uuli_does: string;
  fact?: { value: string; label: string };
  start: { kind: string; ask?: string; piece?: string; topic?: string };
  needs?: string[];
  bucket?: string;
  rests_on: number[];
  items?: string[];
  minutes?: number;
  confidence: 'high' | 'medium' | 'low';
}

/** What a look sends, and what its numbers and ids stand for. */
export interface IdeasPrompt {
  request: SealedRequest<'ideas'>;
  pieces: number;
  /** How many lines are numbered: a cited number above it names nothing. */
  numbered: number;
  /** The reveal claim behind a numbered line, by its number. */
  cites: Map<number, ClaimId>;
  /** The open list items it was given, by id. */
  items: Set<string>;
  /** The parts of their life it was given: id to name. */
  buckets: Map<string, string>;
}

/** What Uuli can do for them, from their switches as they are now. Uuli's own words. */
export function abilityLines(access: AccessChoice | null, w: Words = here): string[] {
  const deep = access?.deep;
  const out = [
    'chat: a chat that opens with the line you write. It drafts, plans and answers from everything Uuli keeps about them.',
    `make: Make something in a Uuli chat. Choose one piece (${MAKE_PIECES.join(', ')}). The result is text in the chat. No files, websites, outside tools or changes elsewhere.`,
    `organize: tidy Downloads, Desktop and Documents into folders or the ${w.trash}, group by group, after they say yes.`,
    'people: Your people: they say who each person they named in Photos is to them.',
    'buckets: Your buckets: they name and arrange the parts of their life.',
    `defender: Defender: checks this ${w.computer}'s security settings and says what to fix.`
  ];
  const readsOn = access?.liveReads === true;
  out.push(
    readsOn
      ? 'On: in a chat, Uuli reads files, folders and a repo’s history in their home folder.'
      : `Off: "${SWITCH_NAME.liveReads}" (in a chat, Uuli reads files, folders and a repo's history).`
  );
  out.push(
    access?.liveWrites === true && readsOn
      ? 'On: in a chat, Uuli makes and changes files (documents, spreadsheets, PDFs) in their write folders, each with Undo.'
      : `Off: "${SWITCH_NAME.liveWrites}" (in a chat, Uuli makes and changes files such as documents, spreadsheets and PDFs).`
  );
  if (deep?.calendar && access?.liveCalendar !== false)
    out.push('On: in a chat, Uuli adds and moves events on their own calendars, with Undo.');
  if (deep?.messages) out.push('On: Uuli reads their messages.');
  if (deep?.mail) out.push('On: Uuli reads their mail.');
  return out;
}

const sha = (text: string) =>
  createHash('sha256').update(text.toLowerCase().trim()).digest('hex').slice(0, 12);

/** An idea's id: its title's, so the same idea under the same title is one idea look after look. */
export const ideaId = (title: string): string => `idea-${sha(title)}`;

/**
 * Exactly the request a look sends: today, the last summary, the reveal's lines, the parts of their
 * life, what matters to them, what is coming, their open list, what they told Uuli, what Uuli can do
 * and what they set aside. Every line passes the `ideas` gate; lines are numbered across sections.
 */
export async function ideasPrompt(now = new Date()): Promise<IdeasPrompt> {
  const mem = await memory();
  const gate = await openGate('ideas');
  const access = await mem.getSetting<AccessChoice>('access');
  let n = 0;
  const num = (text: string) => `[${++n}] ${text}`;

  const found = await summaryLines(gate, (await mem.getSetting<string>('summary')) ?? '');
  const summary = found.map((t) => (t.trim() ? num(t) : t));

  // The reveal's lines as they stand, guesses marked; their numbers map to claims.
  const revealed = (await standing({ sources: ['uuli.reveal'], slots: [null] })).filter(
    (c) => !c.handle?.startsWith('headline:')
  );
  const yours = await heldByYou(revealed.map((c) => c.id));
  const kept = await gate.keep(
    revealed.map((c) => ({
      text: markGuess({ text: c.text, standing: yours.has(c.id) ? 'confirmed' : 'sure' }),
      claim: c.id
    }))
  );
  const cites = new Map<number, ClaimId>();
  const reveal = kept.map((l) => {
    const line = num(l.text);
    cites.set(n, l.claim);
    return line;
  });

  const lb = (await lifeBuckets().catch(() => [])).filter((b) => b.status !== 'dropped');
  const buckets = new Map(lb.map((b) => [b.id, b.name]));
  const bucketLines = await gate.keep(
    lb.map((b) => {
      const holds = b.members
        .slice(0, 8)
        .map((m) => m.label)
        .join(', ');
      return { text: `${b.id}: ${b.name}. ${b.about}${holds ? ` Holds: ${holds}.` : ''}` };
    })
  );

  const cares = linesFor(carePicture(await listCares()), { hears: 'inside', speak: null }).cares;
  const careLines = await gate.keep(cares.map((c) => ({ text: c.text, vector: c.vector })));

  const ahead = await aheadLines(
    {
      from: now,
      to: new Date(now.getTime() + AHEAD_DAYS * 86_400_000),
      label: `the next ${AHEAD_DAYS} days`,
      weekend: false
    },
    { now, gate, theirWords: false }
  ).catch(() => []);
  const coming = ahead.map((l) => ({ ...l, text: num(l.text) }));

  const list = await keepersContext(gate, false, now).catch(() => ({ rows: [] }));
  const items = new Set(list.rows.flatMap((r) => (r.id ? [r.id] : [])));
  const open = list.rows.map((r) => (r.id ? { ...r, text: num(`${r.text} (id ${r.id})`) } : r));

  const told = await toldSection(gate);
  const aside = (await mem.getSetting<Aside[]>('ideas-aside')) ?? [];

  const parts: Part[] = [
    todayLine(now),
    `What Uuli found on this ${here.computer}:`,
    { lines: summary },
    { heading: 'What the reveal told them', lines: reveal },
    { heading: 'The parts of their life (id: name)', lines: bucketLines.map((l) => num(l.text)) },
    { heading: 'What matters to them', lines: careLines.map((l) => num(l.text)) },
    ...slottedParts(`Coming up, the next ${AHEAD_DAYS} days`, coming),
    ...slottedParts('Their open list', open),
    told,
    { heading: 'What Uuli can do for them', lines: abilityLines(access) },
    {
      heading: 'Set aside (never offer these again)',
      lines: aside.map((a) => `- ${a.title}`)
    },
    `Up to ${IDEAS_MAX} ideas, best first.`
  ];
  const request = await gate.seal({ system: [SYSTEM], prompt: parts });
  return { request, pieces: n, numbered: n, cites, items, buckets };
}

const PIECE_WORDS: Record<MakePiece, string> = {
  reply: 'a reply about',
  post: 'a post about',
  outline: 'an outline for',
  brief: 'a brief on',
  plan: 'a plan for',
  checklist: 'a checklist for',
  brainstorm: 'ideas for'
};

/** The card and the first line describe the same draft, even if the AI proposed another action. */
function makeDraft(w: Written) {
  const piece = MAKE_PIECES.find((p) => p === w.start.piece);
  const topic = clean(w.start.topic, 90);
  if (!piece || !topic || w.needs?.length || clean(w.start.ask, 600)) return null;
  const subject = `${PIECE_WORDS[piece]} ${topic}`;
  const title = `Draft ${subject}`;
  return {
    title: w.confidence === 'low' ? `Want me to draft ${subject}?` : title,
    button: w.confidence === 'low' ? 'Yes, draft it' : 'Draft it',
    does: 'I’ll write it here in Uuli so you can review and edit it.',
    start: { kind: 'make' as const, piece, ask: `${title}. Keep the draft in this chat.` }
  };
}

/** A start button's words when the AI's do not fit. */
const START_WORDS: Record<IdeaKind, string> = {
  chat: 'Start',
  make: 'Make it',
  organize: 'Show me the cleanup',
  people: 'Open Your people',
  buckets: 'Open Your buckets',
  defender: 'Open Defender'
};

const clean = (s: unknown, most: number): string =>
  typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, most) : '';

/**
 * The ideas the AI wrote, kept only as far as code can check them: a known start, a chat's first
 * line, cited numbers that name lines it was given, ids it was given, and switches by their names.
 */
export function checkIdeas(
  written: Written[],
  p: Pick<IdeasPrompt, 'numbered' | 'cites' | 'items' | 'buckets'>,
  access: AccessChoice | null,
  aside: ReadonlySet<string> = new Set()
): Idea[] {
  const out: Idea[] = [];
  const seen = new Set<string>();
  for (const w of written) {
    const kind = IDEA_KINDS.find((k) => k === w.start?.kind);
    if (!kind) continue;
    const draft = kind === 'make' ? makeDraft(w) : null;
    const title = draft?.title ?? clean(w.title, 120);
    // A button's words fit a button: four words at most, else the kind's own.
    const said = clean(w.button, 40);
    const button =
      draft?.button ?? (said && said.split(' ').length <= 4 ? said : START_WORDS[kind]);
    const why = clean(w.why, 300);
    const does = draft?.does ?? clean(w.uuli_does, 300);
    if (!title || !why || !does) continue;
    let start: Idea['start'];
    if (kind === 'make') {
      if (!draft) continue;
      start = draft.start;
    } else if (kind === 'chat') {
      const ask = clean(w.start.ask, 600);
      if (!ask) continue;
      start = { kind, ask };
    } else start = { kind };
    const cited = (w.rests_on ?? []).filter(
      (x) => Number.isInteger(x) && x >= 1 && x <= p.numbered
    );
    if (!cited.length) continue;
    let unknown = false;
    const needs: IdeaSwitch[] = [];
    for (const name of w.needs ?? []) {
      const key = (IDEA_SWITCHES as Record<string, IdeaSwitch>)[name.trim()];
      if (!key) unknown = true;
      else if (access?.[key] !== true && !needs.includes(key)) needs.push(key);
    }
    if (unknown) continue;
    // Changing files needs reading them.
    if (needs.includes('liveWrites') && access?.liveReads !== true && !needs.includes('liveReads'))
      needs.unshift('liveReads');
    const id = ideaId(title);
    if (aside.has(id) || seen.has(id)) continue;
    seen.add(id);
    const value = clean(w.fact?.value, 40);
    const label = clean(w.fact?.label, 80);
    const fact = value && value.length <= 12 && label ? { value, label } : undefined;
    const minutes =
      Number.isInteger(w.minutes) && w.minutes! > 0 && w.minutes! <= 600 ? w.minutes : undefined;
    const bucket = w.bucket ? p.buckets.get(w.bucket.trim()) : undefined;
    out.push({
      id,
      title,
      button,
      why,
      does,
      ...(fact ? { fact } : {}),
      start,
      needs,
      ...(bucket ? { bucket } : {}),
      items: [...new Set((w.items ?? []).filter((i) => p.items.has(i)))],
      ...(minutes ? { minutes } : {}),
      guess: w.confidence === 'low',
      restsOn: [...new Set(cited.flatMap((x) => (p.cites.has(x) ? [p.cites.get(x)!] : [])))]
    });
    if (out.length >= IDEAS_MAX) break;
  }
  return out;
}

const g = globalThis as unknown as {
  uuliIdeas?: Promise<void> | null;
  uuliIdeasTried?: number;
};

/** A look is under way. */
export const looking = (): boolean => !!g.uuliIdeas;

/**
 * Takes a new look, once at a time: a second call while one runs gets the same one. Reads in the
 * Mirror's turn, asks the AI outside it, and writes only if no Forget ran since the read.
 */
export function lookForIdeas(now = new Date()): Promise<void> {
  if (g.uuliIdeas) return g.uuliIdeas;
  g.uuliIdeasTried = Date.now();
  g.uuliIdeas = askIdeas(now)
    .catch((e: unknown) => console.error('uuli: could not look for ideas', e))
    .finally(() => {
      g.uuliIdeas = null;
    });
  return g.uuliIdeas;
}

async function askIdeas(now: Date): Promise<void> {
  // Give Home's pending reads a turn before building the next prompt in the background.
  await setImmediate();
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  if (!access?.agent || !(await fullTextAllowed(access, access.agent))) return;
  const read = await inMirrorTurn(async () =>
    (await mem.getSetting<string>('summary')) && (await mem.latestReveal())
      ? {
          prompt: await timeRead('ideas.prepare', () => ideasPrompt(now)),
          forgets: forgetsSoFar(),
          aside: new Set(((await mem.getSetting<Aside[]>('ideas-aside')) ?? []).map((a) => a.id))
        }
      : null
  );
  if (!read || !read.prompt.request.prompt.gate.fullText) return;
  const current = await mem.getSetting<AccessChoice>('access');
  if (!sameProfile(current?.agent, access.agent) || !(await fullTextAllowed(current, access.agent)))
    return;
  const answer = await callAi<{ ideas: Written[] }>({
    ...read.prompt.request,
    agent: access.agent,
    schema: SCHEMA,
    ms: 240_000,
    pieces: read.prompt.pieces
  });
  if (!answer.ok) return;
  const ideas = checkIdeas(
    withContactNames(answer.value.ideas ?? [], await contactNames()),
    read.prompt,
    access,
    read.aside
  );
  await inMirrorTurn(async () => {
    if (forgetsSoFar() !== read.forgets) return;
    const look: Look = { at: new Date().toISOString(), ideas };
    await mem.setSetting('ideas', look);
  });
}

/**
 * The ideas Home shows now: the latest look less what the user answered, what waits on Not now and
 * what rests on a reveal line that no longer stands. Starts a look when the last is old.
 */
export async function ideasView(now = new Date()): Promise<IdeasView> {
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  const look = await mem.getSetting<Look>('ideas');
  const aside = new Set(((await mem.getSetting<Aside[]>('ideas-aside')) ?? []).map((a) => a.id));
  const later = (await mem.getSetting<Record<string, string>>('ideas-later')) ?? {};
  // Home polls while a look is running. Check only the claims the saved cards depend on.
  const ids = [...new Set(look?.ideas.flatMap((i) => i.restsOn) ?? [])];
  const stands = new Set(
    ids.length
      ? (await standing({ ids, sources: ['uuli.reveal'], slots: [null] })).map((c) => c.id)
      : []
  );
  const ideas = (look?.ideas ?? [])
    // Older Make cards had no checked piece or prompt and could promise work in other apps.
    .filter(
      (i) =>
        i.start.kind !== 'make' ||
        (!!access?.agent &&
          access.aiReadsText !== false &&
          MAKE_PIECES.includes(i.start.piece) &&
          !!i.start.ask?.trim() &&
          !i.needs.length)
    )
    .filter((i) => !aside.has(i.id))
    .filter((i) => !(later[i.id] && Date.parse(later[i.id]) > now.getTime()))
    .filter((i) => i.restsOn.every((c) => stands.has(c)))
    .map(({ restsOn: _, ...i }): IdeaView => {
      const needs = i.needs.filter((k) => access?.[k] !== true);
      return { ...i, needs, needsSaid: needs.map((k) => SWITCH_NAME[k]) };
    });
  const stale = !look || now.getTime() - Date.parse(look.at) > IDEAS_EVERY_MS;
  const tried = g.uuliIdeasTried && Date.now() - g.uuliIdeasTried < RETRY_MS;
  // A run's own look comes after its reveal plays (`pipeline.ts`): Home waits for that one.
  const after = afterRunState();
  const runLooks = after === 'waiting for the reveal' || after === 'running';
  const enabled = !!access?.agent && (await fullTextAllowed(access, access.agent));
  if (enabled && stale && !tried && !runLooks && !looking() && (await mem.latestReveal()))
    void lookForIdeas(now);
  return {
    ideas,
    at: look?.at ?? null,
    looking: enabled && (looking() || (runLooks && (!look || stale))),
    noAi: !access?.agent
  };
}

/** The user's answer to one idea: kept so it is never offered again. */
export async function answerIdea(id: string, how: AsideHow | 'later', now = new Date()) {
  const mem = await memory();
  const look = await mem.getSetting<Look>('ideas');
  const idea = look?.ideas.find((i) => i.id === id);
  if (!idea) return false;
  if (how === 'later') {
    const later = (await mem.getSetting<Record<string, string>>('ideas-later')) ?? {};
    // Only answers still waiting are kept.
    const kept = Object.fromEntries(
      Object.entries(later).filter(([, until]) => Date.parse(until) > now.getTime())
    );
    kept[id] = new Date(now.getTime() + LATER_MS).toISOString();
    await mem.setSetting('ideas-later', kept);
    return true;
  }
  const aside = ((await mem.getSetting<Aside[]>('ideas-aside')) ?? []).filter((a) => a.id !== id);
  aside.unshift({ id, title: idea.title, how, at: now.toISOString() });
  await mem.setSetting('ideas-aside', aside.slice(0, ASIDE_KEPT));
  return true;
}

/** Takes back an answer: the idea shows again. */
export async function unanswerIdea(id: string): Promise<boolean> {
  const mem = await memory();
  const aside = (await mem.getSetting<Aside[]>('ideas-aside')) ?? [];
  const later = (await mem.getSetting<Record<string, string>>('ideas-later')) ?? {};
  const had = aside.some((a) => a.id === id) || id in later;
  if (!had) return false;
  await mem.setSetting(
    'ideas-aside',
    aside.filter((a) => a.id !== id)
  );
  delete later[id];
  await mem.setSetting('ideas-later', later);
  return true;
}
