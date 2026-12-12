// The reveal, written: what Uuli understands about the person,
// connected across their life, in its own voice, never a narration of what it read. Two calls to
// the user's own AI at once, from the evidence packs (`packs.ts`): a fast opener, and one writer
// for every chapter, the Mirror and the focus, streamed so each chapter is timed as it completes.
// The receipts are kept for the chapter view, never spoken.
import { revealHelp } from '#lib/capabilities.ts';
import type {
  AgentChoice,
  BucketSlug,
  Chapter,
  Observation,
  Reveal,
  ScriptBeat,
  SourceKind
} from '@uuli/contract';
import { RELATION_KINDS, SOURCE_KINDS, type RevealAsk } from '@uuli/contract';
import { sourcesLine } from '../../reveal/sources.ts';
import { sentencesOf } from '../../truth/sentences.ts';
import { callAi } from '../ai/call.ts';
import { openGate } from '../gate/index.ts';
import { idsOfTags } from '../truth/about.ts';
import type { Insight } from '../mirror.ts';
import type { RevealDiagnostics } from './diagnostics.ts';
import { packsParts, type Packs } from './packs.ts';
import {
  renderRevealNames,
  revealContactNames,
  checkRelations,
  type ReadRelation,
  type RelationOut
} from './relations.ts';
import { todayLine } from '../today.ts';

const SAFE = `Never mention money, health, their home address, home security, religion, politics, sexuality, job searches, other people's jobs, legal matters or bodies. Name a person only as the evidence names them. In narration prefer the supplied personal name or numbered contact label. The Mac restores a contact number to the person's name. A role in parentheses gives context; use the role alone when there is no name or number. A family nickname, contact-card label, greeting or sign-off can reflect a child's perspective or the speaker's household vocabulary. Never promote it into a personal name or a relationship to the user. A third person mentioned in a message is distinct from its sender and recipient. Describe a relationship, in any language, when the user confirmed it or a line explicitly states how the identified contact and user are related. When a line states who someone is, say it plainly; never ask about a relationship a line states, and never ask who someone is to them. Never work it out from how they talk or what they arrange: someone who swaps weekends or sorts school runs with them may not be a partner, and someone they help may not be a friend. Who does a job comes from words that say they do it: getting a club's results, talking about them, or a file or AI prompt that tidies them does not make them the one who keeps them, and the person who sends them most likely does. Never narrow who someone is to one child or one thing ("Sam's other parent") when the evidence names more ("the kids at Lee's"). Call someone a partner only when the evidence calls them one or the user confirmed it. With no word, say what they do together, and put the evidence in "because". Who matters most comes from what the words show (thanks, care, time and plans together), never from how often someone writes: a co-parent in another home, a boss or a school can fill the messages with arrangements. Someone they live apart from is never who they lean on or are closest to unless their words say so. Never ask what someone is called or for a name to use: you see people by a label on purpose, and Uuli shows the user their names. Say when with the dates the evidence gives, and never say "yesterday", "today" or "just" unless a date given is that day. No em-dashes.`;

const VOICE = `How Uuli speaks (this matters more than anything else):
- Speak in conclusions, the way a lifelong friend who has watched them for years would. "Priya is the most important person in your world." "You fix things for other people before your own." Not "you sent Priya 6,000 messages". A conclusion about a person rests on what the words show, not on how many there are.
- Never narrate the data. In what Uuli says aloud, never use the words searched, visited, looked up, wrote, opened, messages, texts, commits, history, files, tabs, sessions, data, "I saw", "I noticed", "I found", "based on", and never a count. They should feel known, not audited.
- Be concrete and straightforward. Use the real names the evidence gives you: people, teams, products, projects, events, places, tools. Use a specific name when it matters to the observation.
- Connect the dots. Connect parts of their life when the evidence links them. One specific, well-supported observation can stand on its own. The quotes are sampled across weeks. Use the measured spread to judge a habit; the number of quotes about it is not its frequency.
- Be right. The evidence comes in two parts, patterns and moments, sorted by code before you see it. A truth, a trait, a motive, a chapter and the headline rest only on patterns. A moment (one sitting, one night or one search chain, however long) may appear only as a dated moment ("one evening in November you went deep on drone rules") or as a question, with confidence "low". The profile's counts are background, never a trait on their own. Before you say why they do something, look for a simpler or different reason in the evidence (a camera they use every week for their own videos is not "for the kids" because of one search). If two readings fit, take the one with more proof or leave it out. A line their list marks open is not done: say it as open, with its day. Who someone is to them must be clear from the evidence.
- Get the basics right: their work, who someone is to them, and whether something still goes on. What they do for a living comes from their calendar, their people and where their time goes, never from what they asked their AI: a prompt is one task. Something "gone quiet", or seen only in months long past, is something they used to do: say "used to", never the present tense, and never a season as if it comes back each year. The evidence shows when it last came up, not when they stopped: say that ("the last parkrun page was in August"), never "until August" or "gave up in August". The latest word wins over how often: one message that says something ended, moved or split outweighs months of the old pattern.
- Commits and commit hours marked "with an AI agent" are an agent's, not the user's: never read them as when the user is awake, works or has their best hours.
- Whose work it is comes from the work context. A repo an organisation owns is that organisation's work, done for or with them: never "your own product", "your company" or "your side project". A repo with no hosted copy found has no remote, so whose it is is unknown: ask, never assume. An owner that is the user's own account is theirs.
- When you are unsure of a basic, ask it as a question in that truth ("Do you still swim at the lido? It has gone quiet since June."), give it in "question" with what it expects, with confidence "low", never as a flat claim, and never in the headline. Never ask who someone is to them: say what their words state, or what you do together.
- Survey every evidence section before selecting observations. Prefer independent activities, occasions and sources across chapters. Give each truth a "subject": a short phrase naming its concrete subject. Reuse exactly the same phrase for observations about the same person doing the same activity, including paraphrases across chapters. A Mirror truth needs a distinct insight of its own. Use an exchange as evidence for at most one observation across the reveal, even if it shows several qualities. Weeks of contact with a person establish how often they talk. A subject in one quote belongs to that occasion. Look across other topics and sources for the next observation. Leave a slot empty when the evidence repeats. Use the label in the person's heading throughout, including in the opener and Mirror. With an ambiguous label, describe the activity without naming the person.
- Confident, warm, short. A truth they have never said out loud beats a fact they already know.
- "because" is the proof, kept for when they ask "how do you know?": independent occasions with their dates. Several replies about one event count as one occasion. It is shown, never spoken.`;

export const PORTRAIT_SYSTEM = `You are Uuli. You live on the user's Mac and you have been through all of it: their work, their people, their nights, what they love. This is their reveal, the moment they learn whether you really know them. Write two to four of these chapters, in this order, leaving out any the patterns do not support, then the Mirror:
1. "people": the people who matter most to them, and what each one is to them, as their words say it.
2. "work": how they work, and what really drives the work.
3. "love": what they love when nobody needs anything from them. Only from patterns outside their work; leave it out rather than build it on moments.
4. "becoming": what is changing in them. Only when a pattern shows a change over time (a month unlike the months before it, something gone quiet, something new that has lasted weeks); otherwise leave it out. Say what ended and what began, each with its own dates; never that one took the other's place, replaced it or led to it, unless their own words say so.
5. "mirror", the Mirror: two or three things their world says about them that they might not see themselves. Not facts they know, but the pattern underneath, each joining at least two parts of their life: a tension between two things they do, a rhythm they may not notice, what is growing and what is fading, what they start and do not finish, where their attention goes against where they say it goes, a strength the evidence shows that they undervalue. Kind and honest, never flattering, never a diagnosis.

${VOICE}

When the patterns show mostly their work, say so plainly once ("This Mac mostly shows your work"), and do not stretch a moment into a passion. Fewer true chapters beat more guessed ones.

Each chapter has a short title, a spoken "opener" that sets it up (a conclusion too), and one to three truths, strongest first. "opener_rests_on" gives the places (from 1) of the chapter's truths the opener rests on.

Some evidence lines carry a tag ([P1], [R2], [Q1], [C1], [L1], [M1], [G1]): a person, a project, something gone quiet, a repeating event, a list item, a moment, a group chat. Each truth gives "about": the tags of the lines it rests on, or none. A truth whose tags are all moments is dropped, unless it gives a question. Each Mirror truth also gives "rests_on": the truths in the other chapters it builds on, each as its chapter id and place, from 1 ("love-2").

Then the headline: two sentences that capture who they are, drawn from the chapters that matter most, in the second person ("You build…"), never a guess. Each sentence comes with "rests_on": the truths it rests on, each as its chapter id and place, from 1 ("work-1", "people-2"). Say nothing in the headline that those truths do not say.

Then the focus. Out of what the Mirror showed, offer them something to work on, the way a friend who wants good things for them would. "ask" is one spoken line that names what you see and asks what they want to work on. "options" are two or three things they could choose, each a short line in their own terms that starts with a verb ("Finish one thing before the next idea", "Keep Sunday for the family"), each following from a Mirror truth. ${revealHelp}

Then the close: one or two spoken sentences to end on.

Then "people": each person (a line with a [P] tag) whose lines under it state who they are to the user. "person" is the tag ("P2"); "is" is what they are to the user in a few plain English words ("son", "fiancée", "mum", "neighbour"), and "kind" the kind it is when one fits; "said" is the words that state it, copied exactly from one of that person's lines. Give "speaker" from the message heading (user or contact). Classify its "basis" as explicit when the line states a relationship between those two people, address for a form of address alone, or third_party for a reference to someone else. Only explicit readings are kept; never from how often they talk or what they arrange. Leave out anyone no line states.

${SAFE}`;

const OPENER_SYSTEM = `You are Uuli. You live on the user's Mac and you have been through all of it. Write the first ten seconds of their reveal, the spoken open: greet them by first name only if the evidence gives it, then one line that tells them you understand them, not that you read their Mac.

${VOICE}

${SAFE}`;

const truthSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['spoken', 'because', 'confidence', 'subject'],
  properties: {
    spoken: { type: 'string' },
    subject: { type: 'string' },
    confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
    about: { type: 'array', items: { type: 'string' } },
    rests_on: { type: 'array', items: { type: 'string' } },
    question: {
      type: 'object',
      additionalProperties: false,
      required: ['text', 'expects'],
      properties: {
        text: { type: 'string' },
        expects: { type: 'string', enum: ['yes_no', 'open'] }
      }
    },
    because: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['source', 'when', 'detail'],
        properties: {
          source: { type: 'string', enum: [...SOURCE_KINDS] },
          when: { type: 'string' },
          detail: { type: 'string' }
        }
      }
    }
  }
};

/** Chapter ids in the order the reveal plays them; any may be left out, and nothing else is kept. */
const CHAPTER_ORDER = ['people', 'work', 'love', 'becoming', 'mirror'];
/** Truths a chapter keeps at most. */
const TRUTHS_MOST = 3;

const PORTRAIT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['chapters', 'focus', 'close'],
  properties: {
    chapters: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'title', 'opener', 'opener_rests_on', 'truths'],
        properties: {
          id: { type: 'string', enum: CHAPTER_ORDER },
          title: { type: 'string' },
          opener: { type: 'string' },
          opener_rests_on: { type: 'array', items: { type: 'integer' } },
          truths: { type: 'array', items: truthSchema }
        }
      }
    },
    headline: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['sentence', 'rests_on'],
        properties: {
          sentence: { type: 'string' },
          rests_on: { type: 'array', items: { type: 'string' } }
        }
      }
    },
    focus: {
      type: 'object',
      additionalProperties: false,
      required: ['ask', 'options'],
      properties: {
        ask: { type: 'string' },
        options: { type: 'array', items: { type: 'string' } }
      }
    },
    close: { type: 'string' },
    people: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['person', 'is', 'said', 'speaker', 'basis'],
        properties: {
          person: { type: 'string' },
          speaker: { type: 'string', enum: ['user', 'contact'] },
          basis: { type: 'string', enum: ['explicit', 'address', 'third_party'] },
          is: { type: 'string' },
          kind: { type: 'string', enum: [...RELATION_KINDS] },
          said: { type: 'string' }
        }
      }
    }
  }
};

const OPENER_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['open'],
  properties: { name: { type: 'string' }, open: { type: 'string' } }
};

export interface Truth {
  subject?: string;
  spoken: string;
  confidence: 'high' | 'medium' | 'low';
  because: { source: SourceKind; when: string; detail: string }[];
  /** The tags of the evidence lines it rests on ("P1"). */
  about?: string[];
  /** A Mirror truth: the truths in other chapters it builds on ("love-2"). */
  rests_on?: string[];
  /** The question it asks, as the AI gave it: its words and whether Yes and No answer it. */
  question?: RevealAsk;
  /** Set in code: it rests only on list items still open (`checkClaims`), so Memory says it as open. */
  open?: true;
}
export interface ChapterOut {
  id: string;
  title: string;
  opener: string;
  /** The places (from 1) of the truths the opener rests on. */
  opener_rests_on?: number[];
  truths: Truth[];
}
export interface PortraitOut {
  chapters: ChapterOut[];
  /** Each headline sentence with the truths it rests on ("work-1"). */
  headline?: { sentence: string; rests_on: string[] }[];
  focus: { ask: string; options: string[] };
  close: string;
  /** Who each person is to the user, as a line under them states it (`reveal/relations.ts`). */
  people?: RelationOut[];
}
interface OpenerOut {
  /** An older opener wrote the headline too; the portrait writes it now, with what it rests on. */
  headline?: string;
  name?: string;
  open: string;
}

/** Words that narrate the data rather than say what Uuli understands. */
export const NARRATES =
  /\b(search(ed|es|ing)?|visit(ed|s)?|looked up|wrote|opened|messages?|texts?|commits?|history|files?|tabs?|sessions?|data|I saw|I noticed|I found|based on)\b|\b\d[\d,.]*\b/i;

/** One AI call's clock, in ms since `writeReveal` began. */
export interface WriteCall {
  id: string;
  effort: string;
  promptChars: number;
  sentAt: number;
  firstTextAt: number | null;
  doneAt: number | null;
  tokens: number | null;
  ok: boolean | null;
}

export interface Written {
  reveal: Reveal;
  /** The Mirror chapter as insights, for the Mirror page. */
  mirror: Insight[];
  /** Who each person is to the user, read from their words and checked (`checkRelations`). */
  relations: ReadRelation[];
  calls: WriteCall[];
  /** When the opener was ready, and when each chapter was whole in the stream, in ms. */
  openerAt: number | null;
  chapterTimes: number[];
}

/**
 * Writes the reveal from the packs: the opener and the chapters at once. Null when the chapters
 * could not be written (the caller falls back). `onCall` sees each call as it changes.
 */
export async function writeReveal(
  agent: AgentChoice,
  p: Packs,
  hooks: {
    /** The run's own clock: the evidence opens with its date, so a reveal dated in the past is dated then. */
    now?: Date;
    diagnostics?: RevealDiagnostics;
    onCall?: (c: WriteCall) => void;
    onOpener?: () => void;
    onChapter?: (n: number) => void;
  } = {}
): Promise<Written | null> {
  const t0 = performance.now();
  const since = () => Math.round(performance.now() - t0);
  const evidence = [todayLine(hooks.now ?? new Date()), ...packsParts(p)];
  const calls: WriteCall[] = [];
  let openerAt: number | null = null;
  const chapterTimes: number[] = [];

  const ask = async <T>(
    id: string,
    system: string,
    schema: Record<string, unknown>,
    effort: 'low' | 'medium',
    onPartial?: (partial: string) => void
  ): Promise<T | null> => {
    let partial = '';
    const call: WriteCall = {
      id,
      effort,
      promptChars: p.chars,
      sentAt: since(),
      firstTextAt: null,
      doneAt: null,
      tokens: null,
      ok: null
    };
    calls.push(call);
    hooks.onCall?.(call);
    // Each call seals the packs on its own gate; what building them held counts on the first.
    const gate = await openGate('reveal', { heldBefore: calls.length === 1 ? p.withheld : [] });
    const request = await gate.seal({ system: [system], prompt: evidence });
    const r = await callAi<T>({
      ...request,
      agent,
      schema,
      effort: agent.cli === 'claude' ? effort : undefined,
      ms: 300_000,
      onLine: (e) => {
        const d = (e.event as { delta?: { partial_json?: string } } | undefined)?.delta;
        if (!d?.partial_json) return;
        if (call.firstTextAt === null) call.firstTextAt = since();
        partial += d.partial_json;
        onPartial?.(partial);
      }
    });
    call.doneAt = since();
    call.ok = r.ok;
    call.tokens = r.ok ? (r.tokens ?? null) : null;
    hooks.onCall?.(call);
    return r.ok ? r.value : null;
  };

  const opener = ask<OpenerOut>('opener', OPENER_SYSTEM, OPENER_SCHEMA, 'low').then((o) => {
    openerAt = since();
    hooks.onOpener?.();
    return o;
  });
  // One writer for every chapter, so each fact is said once and the chapters agree; the stream
  // says when each chapter is whole.
  const portrait = ask<PortraitOut>(
    'portrait',
    PORTRAIT_SYSTEM,
    PORTRAIT_SCHEMA,
    'low',
    (partial) => {
      const n = closedChapters(partial);
      while (chapterTimes.length < n) {
        chapterTimes.push(since());
        hooks.onChapter?.(chapterTimes.length);
      }
    }
  );
  const [o, written] = await Promise.all([opener, portrait]);
  if (!written?.chapters?.length) return null;
  const pr = checkClaims(written, new Set(p.momentTags), new Set(p.openTags ?? []));
  const relations = checkRelations(written.people, p.cites, p.heard ?? {}, hooks.diagnostics);
  hooks.diagnostics?.record({
    step: 'writer',
    proposed: written.chapters.reduce((n, c) => n + c.truths.length, 0),
    kept: pr.chapters.reduce((n, c) => n + c.truths.length, 0),
    proposedRoles: written.people?.length ?? 0,
    acceptedRoles: relations.length
  });
  if (!pr.chapters.length) return null;
  // The AI sees people as "contact N"; the user's own screen shows who each one is. The Mirror's
  // insights are named as they are kept (`applyLook`).
  const reveal = renderRevealNames(
    assemble(o, pr, p.cites),
    await revealContactNames(),
    'packs',
    hooks.diagnostics
  );
  return {
    reveal,
    mirror: mirrorOf(reveal, pr),
    relations,
    calls,
    openerAt,
    chapterTimes
  };
}

/** The question a truth gives, when it gives one in the form the schema names. */
export function askOf(t: Pick<Truth, 'question'>): RevealAsk | undefined {
  const q = t.question;
  const text = typeof q?.text === 'string' ? q.text.trim() : '';
  return text && (q?.expects === 'yes_no' || q?.expects === 'open')
    ? { text, expects: q.expects }
    : undefined;
}

/**
 * The portrait as the evidence allows it, checked in code after writing. A truth whose cited tags
 * are all moments (`Packs.momentTags`) is dropped, unless it gives a question, which is kept
 * at confidence "low". A truth whose cited tags, besides the people it names, are all list items
 * still open (`Packs.openTags`) is kept, marked `open`: it is said as open, never dropped. Each
 * chapter keeps its first `TRUTHS_MOST` truths, once per id, in `CHAPTER_ORDER`; one left with
 * none goes. What the opener, the Mirror and the headline rest on follows each truth to its new
 * place, and a headline sentence that rested only on dropped truths goes.
 */
export function checkClaims(
  pr: PortraitOut,
  momentTags: ReadonlySet<string>,
  openTags: ReadonlySet<string> = new Set()
): PortraitOut {
  const tagOf = (t: string) => t.replace(/[[\]\s]/g, '').toUpperCase();
  const onMoments = (t: Truth) =>
    !!t.about?.length && t.about.every((a) => momentTags.has(tagOf(a)));
  const onOpen = (t: Truth) => {
    const what = (t.about ?? []).map(tagOf).filter((a) => !a.startsWith('P'));
    return what.length > 0 && what.every((a) => openTags.has(a));
  };
  // The schema has no `open`: only this check sets it.
  const marked = (t: Truth): Truth => (onOpen(t) ? { ...t, open: true } : t);
  // Each kept truth's new place, by its old id ("love-3" to "love-2").
  const placed = new Map<string, string>();
  const kept: ChapterOut[] = [];
  const subjects = new Set<string>();
  for (const id of CHAPTER_ORDER) {
    const c = pr.chapters.find((x) => x.id === id);
    if (!c) continue;
    const truths: Truth[] = [];
    c.truths.forEach((t, i) => {
      if (truths.length >= TRUTHS_MOST) return;
      if (onMoments(t) && !askOf(t)) return;
      const subject = t.subject
        ?.normalize('NFKC')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
      if (subject && subjects.has(subject)) return;
      if (subject) subjects.add(subject);
      truths.push(marked(onMoments(t) ? { ...t, confidence: 'low' } : t));
      placed.set(`${id}-${i + 1}`, `${id}-${truths.length}`);
    });
    if (!truths.length) continue;
    const opener = (c.opener_rests_on ?? []).flatMap((n) => {
      const to = placed.get(`${id}-${n}`);
      return to ? [Number(to.slice(id.length + 1))] : [];
    });
    kept.push({ ...c, opener_rests_on: [...new Set(opener)], truths });
  }
  const follow = (ids: string[] = []) => [
    ...new Set(
      ids.flatMap((id) => {
        const to = placed.get(id);
        return to ? [to] : [];
      })
    )
  ];
  const chapters = kept.map((c) => ({
    ...c,
    truths: c.truths.map((t) => (t.rests_on ? { ...t, rests_on: follow(t.rests_on) } : t))
  }));
  // A sentence that rested on truths, none of them kept, goes; one that cited none stays.
  const headline = pr.headline?.flatMap((h) => {
    const rests = follow(h.rests_on);
    return rests.length || !h.rests_on?.length ? [{ ...h, rests_on: rests }] : [];
  });
  return { ...pr, chapters, ...(headline ? { headline } : {}) };
}

/**
 * The Mirror chapter's truths as the Mirror's insights. Each rests on the reveal line it is (its
 * own observation, first) and on the lines in other chapters it builds on, by observation id, and
 * is about what that line is about. The run turns the lines into claim ids once the reveal is
 * formed (`pipeline.ts`).
 */
export function mirrorOf(reveal: Reveal, pr: Pick<PortraitOut, 'chapters'>): Insight[] {
  const known = new Map(reveal.observations.map((x) => [x.id, x]));
  return (pr.chapters.find((c) => c.id === 'mirror')?.truths ?? []).map((t, i): Insight => {
    const own = `mirror-${i + 1}`;
    const builds = (t.rests_on ?? []).filter((id) => id !== own && known.has(id));
    return {
      claim: t.spoken,
      evidence: t.because.map((x) => ({ source: x.source, detail: `${x.when}: ${x.detail}` })),
      because: t.because[0] ? `${t.because[0].when}: ${t.because[0].detail}` : '',
      confidence: t.confidence,
      about: known.get(own)?.about ?? [],
      lines: [own, ...new Set(builds)]
    };
  });
}

/**
 * Whether a reveal line joins Memory as something Uuli worked out. A Mirror line is a pattern
 * underneath, not a fact: it stays on the Mirror (ruling 3, 2026-12-08).
 */
export const notMirror = (o: Pick<Observation, 'chapterId'>): boolean => o.chapterId !== 'mirror';

const BUCKET: Record<string, BucketSlug> = {
  people: 'people',
  work: 'projects',
  love: 'play',
  becoming: 'learning',
  mirror: 'rhythm'
};

/** How many chapter objects of a streamed answer are complete so far. */
function closedChapters(partial: string): number {
  const key = partial.indexOf('"chapters"');
  const open = key < 0 ? -1 : partial.indexOf('[', key);
  if (open < 0) return 0;
  let depth = 0;
  let inString = false;
  let done = 0;
  for (let i = open; i < partial.length; i++) {
    const c = partial[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') {
      depth--;
      if (depth === 1 && c === '}') done++;
      if (depth === 0) break;
    }
  }
  return done;
}

/**
 * The lab's answers as a reveal the player can play: opener, each theme, the last chapter. Each
 * truth's tags are read against `cites` (`Packs.cites`) into what its observation is about.
 */
export function assemble(
  o: OpenerOut | null,
  pr: PortraitOut | null,
  cites?: Readonly<Record<string, readonly string[]>>
): Reveal {
  const observations: Observation[] = [];
  const chapters: Chapter[] = [];
  const script: ScriptBeat[] = [];
  const beat = (b: Omit<ScriptBeat, 'id'>) => script.push({ ...b, id: `b${script.length}` });
  beat({ kind: 'open', text: o?.open ?? 'I know you a little better now. Here is who I see.' });
  const addChapter = (
    id: string,
    title: string,
    opener: string,
    truths: Truth[],
    restsOn: number[] | undefined
  ) => {
    const ids: string[] = [];
    truths.forEach((t, i) => {
      const oid = `${id}-${i + 1}`;
      ids.push(oid);
      observations.push({
        id: oid,
        claim: t.spoken,
        evidence: t.because.map((x) => ({ source: x.source, detail: `${x.when}: ${x.detail}` })),
        why: sourcesLine(t.because.map((x) => x.source)),
        confidence: t.confidence,
        bucket: BUCKET[id] ?? 'work',
        highlights: [],
        chapterId: id,
        about: idsOfTags(cites, t.about),
        // Rests only on list items still open: Memory says it under "Still open".
        ...(t.open ? { open: true as const } : {}),
        // The question the AI said it asks, so the screen offers Yes and No or a box by it.
        ...(askOf(t) ? { question: askOf(t) } : {})
      });
    });
    // The opener rests on the truths it cites; with none cited, on every truth in its chapter.
    const cited = (restsOn ?? []).map((n) => ids[n - 1]).filter(Boolean);
    chapters.push({
      id,
      title,
      bucket: BUCKET[id],
      observationIds: ids,
      restsOn: cited.length ? [...new Set(cited)] : ids
    });
    beat({ kind: 'chapter', chapterId: id, text: opener });
    truths.forEach((t, i) =>
      beat({ kind: 'observation', chapterId: id, observationId: ids[i], text: t.spoken })
    );
  };
  for (const c of pr?.chapters ?? [])
    addChapter(c.id, c.title, c.opener, c.truths, c.opener_rests_on);
  // The portrait's headline cites its truths by id; only ids that are truths count.
  const known = new Set(observations.map((x) => x.id));
  // One item may hold two sentences: each sentence carries its item's cites.
  const said = (pr?.headline ?? []).flatMap((h) =>
    sentencesOf(h.sentence ?? '').map((sentence) => ({ sentence, rests_on: h.rests_on ?? [] }))
  );
  if (pr) {
    beat({ kind: 'question', text: pr.focus.ask, choices: pr.focus.options.slice(0, 3) });
    beat({ kind: 'close', text: pr.close });
  }
  return {
    headline: said.length ? said.map((h) => h.sentence).join(' ') : (o?.headline ?? ''),
    ...(said.length
      ? {
          headlineRestsOn: said.map((h) => [...new Set(h.rests_on.filter((id) => known.has(id)))])
        }
      : {}),
    name: o?.name,
    observations,
    questions: pr ? [pr.focus.ask] : [],
    withheld: [],
    chapters,
    script,
    stats: { sources: 0, items: 0, ms: 0 },
    generatedBy: 'claude',
    createdAt: new Date().toISOString()
  };
}
