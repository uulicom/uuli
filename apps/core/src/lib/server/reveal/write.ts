// One storyteller writes the whole arc. A separate reader checks direct messages
// for explicit relationships. The broader reveal supplies investigated examples.
import { completedItems, rejectionCounts, validation } from './recovery.ts';
import { revealDelta, revealEffort, STORY_MS } from './request.ts';
import { here } from '../words.ts';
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
import { writerEvidence, type References } from './writer-evidence.ts';
import { firstPersonClose, guessesRelationship, NARRATION } from './narration.ts';
import { todayLine } from '../today.ts';

const SAFE = `Never mention money, health, their home address, home security, religion, politics, sexuality, job searches, other people's jobs, legal matters or bodies. Name a person only as the evidence names them. In narration prefer the supplied personal name or numbered contact label. The ${here.computer} restores a contact number to the person's name. A role in parentheses gives context; use the role alone when there is no name or number. A family nickname, contact-card label, greeting or sign-off can reflect a child's perspective or the speaker's household vocabulary. Never promote it into a personal name or a relationship to the user. A third person mentioned in a message is distinct from its sender and recipient. Describe a relationship, in any language, when the user confirmed it or a line explicitly states how the identified contact and user are related. When a line states who someone is, say it plainly; never ask about a relationship a line states, and never ask who someone is to them. Never work it out from how they talk or what they arrange: someone who swaps weekends or sorts school runs with them may not be a partner, and someone they help may not be a friend. Who does a job comes from words that say they do it: getting a club's results, talking about them, or a file or AI prompt that tidies them does not make them the one who keeps them, and the person who sends them most likely does. Never narrow who someone is to one child or one thing ("Sam's other parent") when the evidence names more ("the kids at Lee's"). Call someone a partner only when the evidence calls them one or the user confirmed it. With no word, say what they do together, and put the evidence in "because". Who matters most comes from what the words show (thanks, care, time and plans together), never from how often someone writes: a co-parent in another home, a boss or a school can fill the messages with arrangements. Someone they live apart from is never who they lean on or are closest to unless their words say so. Never ask what someone is called or for a name to use: you see people by a label on purpose, and Uuli shows the user their names. Keep dates in the private evidence only. No em-dashes.`;

const VOICE = `How Uuli speaks (this matters more than anything else):
- Speak warmly and stay within what the evidence actually shows. Never rank people by importance. A conclusion about a person rests on what the words show, not on how many there are.
- Never narrate the data. In what Uuli says aloud, never use the words searched, visited, looked up, wrote, opened, messages, texts, commits, history, files, tabs, sessions, data, "I saw", "I noticed", "I found", "based on", and never a count. They should feel known, not audited.
- Be concrete and straightforward. Use the real names the evidence gives you: people, teams, products, projects, events, places, tools. Use a specific name when it matters to the observation.
- A recurring conversation does not make a topic of conversation recurrent. Never infer their job from a project. Something gone quiet is in the past. Never infer why it stopped.
- Commits and commit hours marked "with an AI agent" are an agent's, not the user's: never read them as when the user is awake, works or has their best hours.
- Whose work it is comes from the work context. A repo an organisation owns is that organisation's work, done for or with them: never "your own product", "your company" or "your side project". A repo with no hosted copy found has no remote, so whose it is is unknown: ask, never assume. An owner that is the user's own account is theirs.
- When you are unsure of a basic, ask it as a question in that truth ("Do you still swim at the lido?"), give it in "question" with what it expects, with confidence "low", never as a flat claim, and never in the headline. Never ask who someone is to them: say what their words state, or what you do together.
- Survey every evidence section before selecting observations. Prefer independent activities, occasions and sources across chapters. Give each truth a "subject": a short phrase naming its concrete subject. Reuse exactly the same phrase for observations about the same person doing the same activity, including paraphrases across chapters. A Mirror truth needs a distinct insight of its own. Use an exchange as evidence for at most one observation across the reveal, even if it shows several qualities. Weeks of contact with a person establish how often they talk. A subject in one quote belongs to that occasion. Look across other topics and sources for the next observation. Leave a slot empty when the evidence repeats. Use the label in the person's heading throughout, including in the opener and Mirror. With an ambiguous label, describe the activity without naming the person.
- Confident, warm, short. A truth they have never said out loud beats a fact they already know.
- "because" is the proof, kept for when they ask "how do you know?": independent occasions with their dates. Several replies about one event count as one occasion. It is shown, never spoken.`;

const SHORT_STORY =
  'Aim for 130 to 190 spoken words across the whole story. Pick the strongest two or three chapters plus the Mirror if supported. One or two short truths per chapter.';

function portraitSystem(study?: string) {
  return `You are Uuli. You see a partial sample of the user's life. This is their reveal, the moment they learn whether you really know them. Write up to four of these chapters, in this order, leaving out any the patterns do not support, then the Mirror. When given evidence packs, return at least one grounded chapter with at least one supported truth. Never invent evidence:
1. "people": how someone fits into the shape of their days. Frequent contact alone says nothing about closeness.
2. "work": how they work, and what really drives the work.
3. "love": what they love when nobody needs anything from them. Only from patterns outside their work; leave it out rather than build it on moments.
4. "becoming": what is changing in them. Only when a pattern shows a change over time (a month unlike the months before it, something gone quiet, something new that has lasted weeks); otherwise leave it out. Keep the dates of what changed in "because" only; never that one took the other's place, replaced it or led to it, unless their own words say so.
5. "mirror", the Mirror: up to three reflections, each joining two different parts of their life. Speak as Uuli in the first person here. The player introduces this section by name. Give it the title "The Mirror" and a short, personal opener that turns back to an earlier detail. Skip the opener if it would just announce the chapter.
For each reflection, pick two choices the listener has already heard about. Bring them together briefly and spend most of the line on what becomes visible only when you hold them together. Look for a real tension, an overlooked strength, or a possible blind spot. What does one choice make easier, and what might it cost? Let the strongest connection land last. Vary the phrasing. Use language like "I wonder whether" for an interpretation and leave room to disagree. Never claim to know a motive, a feeling, how someone else sees them, or a hidden cost. Never diagnose or prescribe.
Before keeping a reflection, ask whether it adds anything beyond the two facts, whether both are needed, and whether a simpler explanation fits. Drop generic praise, personality labels and recaps. One grounded insight is enough. Leave the Mirror out if none survive.

${VOICE}

Never infer what this ${here.computer} is mainly used for or how much of their life is work. Volume reflects coverage. Consider relationships, interests, personal routines and work separately. No quota for any of them.
Each "because" entry copies the numbered line's integer "ref". A subject measures only what repeats on that line. A context describes a broader pattern such as a conversation or cluster. Give one short receipt per supporting line, with its date or range in "when". Each Mirror truth needs two distinct recurring subjects. Never promote details from context into habits.

Tell one ${study ? 'connected' : 'short'} story addressing the listener as "you", the way a perceptive friend tells someone something they recognize about themselves. Choose a thread that two independent patterns genuinely share. If they have no common thread, let a change of scene show a contrast. Never invent a motive, feeling, relationship, cause, scene or dialogue to tie them together.
Open in the middle of a recognizable routine. Let the listener picture it. Make each next line add something the last one could not tell us. Change scenes with a short bridge, then let a later detail change the meaning of the opening. The Mirror earns a new insight by bringing the strands together. Finish with a small invitation that fits the story. Avoid generic praise, canned greetings, chapter announcements and recaps.
Keep calendar dates, months, years, timestamps and the order of individual events in the evidence alone. No spoken timelines. Use natural time like "after dinner" only for a measured rhythm. For change, show what is different now.
${study ?? SHORT_STORY}
Each spoken truth should stand on its own when reopened and still follow the previous line naturally. Each chapter has a short visual title and a spoken "opener" that bridges into the next idea without repeating it. "opener_rests_on" gives positions starting at 1 of this chapter's truths that support the bridge.
Write "open" as one specific line grounded in a listed lead ref. Set "lead" to that integer, or 0 with no eligible subject. Never guess their first name. In "suggestions" offer up to three practical next steps starting with verbs, each grounded in a different remaining lead ref. Give "ask" as a short question offering a choice about what they want to make room for. "close" is a warm sendoff that echoes the opening without repeating the claim or assuming their answer.

A line their list marks open is not done: say it as open, with its day in "because" only. Some evidence lines carry a tag ([P1], [R2], [Q1], [C1], [L1], [M1], [G1]): a person, a project, something gone quiet, a repeating event, a list item, a moment, a group chat. Each truth gives "about": the tags of the lines it rests on, or none. A truth whose tags are all moments is dropped, unless it gives a question. Each Mirror truth also gives "rests_on": the truths in the other chapters it builds on, each as its chapter id and place, from 1 ("love-2").

Then the headline: two sentences that capture who they are, drawn from the chapters that matter most, in the second person ("You build…"), never a guess. Each sentence comes with "rests_on": the truths it rests on, each as its chapter id and place, from 1 ("work-1", "people-2"). Say nothing in the headline that those truths do not say.

${revealHelp}

${SAFE}

${NARRATION}`;
}

export const PORTRAIT_SYSTEM = portraitSystem();

const RELATION_SYSTEM = `Read only explicit relationships. Return "people" for each person (a line with a [P] tag) whose lines under it state who they are to the user. "person" is the tag ("P2"); "is" is what they are to the user in a few plain English words ("son", "fiancée", "mum", "neighbour"), and "kind" the kind it is when one fits; "said" is the words that state it, copied exactly from one of that person's lines. Give "speaker" from the message heading (user or contact). Classify its "basis" as explicit when the line states a relationship between those two people, address for a form of address alone, or third_party for a reference to someone else. Only explicit readings are kept; never from how often they talk or what they arrange. Leave out anyone no line states.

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
        required: ['ref', 'source', 'when', 'detail'],
        properties: {
          ref: { type: 'integer' },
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
const STUDY_MAX_OBSERVATIONS = 18;

const FRAME_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['open', 'lead', 'suggestions', 'ask', 'close'],
  properties: {
    open: { type: 'string' },
    lead: { type: 'integer' },
    suggestions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['ref', 'text'],
        properties: { ref: { type: 'integer' }, text: { type: 'string' } }
      }
    },
    ask: { type: 'string' },
    close: { type: 'string' }
  }
};

const PORTRAIT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [...FRAME_SCHEMA.required, 'chapters'],
  properties: {
    ...FRAME_SCHEMA.properties,
    chapters: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'title', 'opener', 'opener_rests_on', 'truths'],
        properties: {
          id: { type: 'string', enum: CHAPTER_ORDER },
          title: { type: 'string' },
          opener: { type: 'string' },
          opener_rests_on: { type: 'array', items: { type: 'integer' } },
          truths: { type: 'array', minItems: 1, items: truthSchema }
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
    }
  }
};

const RELATION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['people'],
  properties: {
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

export interface Truth {
  subject?: string;
  spoken: string;
  confidence: 'high' | 'medium' | 'low';
  because: { ref?: number; source: SourceKind; when: string; detail: string }[];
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

interface Opening extends OpenerOut {
  lead: number;
  ask?: string;
  suggestions: { ref: number; text: string }[];
  close: string;
}

export function bookends(o: Opening | null, leads: ReadonlySet<number>) {
  const used = new Set<number>();
  const take = (ref: number) => {
    if (!leads.has(ref) || used.has(ref)) return false;
    used.add(ref);
    return true;
  };
  const opener =
    o?.open?.trim() && !guessesRelationship(o.open) && take(o.lead)
      ? { open: o.open.trim() }
      : null;
  const options = (o?.suggestions ?? []).flatMap((s) =>
    s.text.trim() && !guessesRelationship(s.text) && take(s.ref) ? [s.text.trim()] : []
  );
  const focus = {
    ask:
      (o?.ask && !guessesRelationship(o.ask) && o.ask.trim()) ||
      'What would you like to work on together?',
    options: [...new Set(options)].slice(0, 3)
  };
  return { opener, focus, close: firstPersonClose(o?.close) };
}

export type WriterFailure =
  'sign-in' | 'limit' | 'failed' | 'timeout' | 'no-ledger' | 'unreadable' | 'empty' | 'rejected';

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
  recovered?: boolean;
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
 * Writes the story and checks the relationships in parallel. Null when the chapters
 * could not be written (the caller falls back).
 */
export async function writeReveal(
  agent: AgentChoice,
  p: Packs,
  hooks: {
    /** The run's own clock: the evidence opens with its date, so a reveal dated in the past is dated then. */
    now?: Date;
    diagnostics?: RevealDiagnostics;
    /** The numbered investigations and their evidence checks. */
    study?: {
      evidence: {
        portrait: Packs;
        roles: Packs;
        refs: References;
        leads: ReadonlySet<number>;
        persons: ReadonlyMap<number, string>;
      };
      system: string;
      verify(pr: Pick<PortraitOut, 'chapters'>): ReadonlySet<Truth>;
      removeHeadings(pr: PortraitOut): void;
    };
    onFailure?: (reason: WriterFailure) => void;
    deferValidation?: (report: (recovered: boolean) => void) => void;
    onOpener?: () => void;
    onChapter?: (n: number) => void;
  } = {}
): Promise<Written | null> {
  const t0 = performance.now();
  const since = () => Math.round(performance.now() - t0);
  const {
    portrait: material,
    roles,
    leads,
    refs,
    persons
  } = hooks.study?.evidence ?? writerEvidence(p);
  const today = todayLine(hooks.now ?? new Date());
  const calls: WriteCall[] = [];
  let recovered = false;
  let openerAt: number | null = null;
  const chapterTimes: number[] = [];

  const ask = async <T>(
    id: 'relationships' | 'portrait',
    system: string,
    schema: Record<string, unknown>,
    onPartial?: (partial: string) => void
  ): Promise<T | null> => {
    let partial = '';
    const call: WriteCall = {
      id,
      effort: revealEffort(agent) ?? 'default',
      promptChars: id === 'relationships' ? roles.chars : material.chars,
      sentAt: since(),
      firstTextAt: null,
      doneAt: null,
      tokens: null,
      ok: null
    };
    calls.push(call);
    // Each call seals the packs on its own gate; what building them held counts on the first.
    const gate = await openGate('reveal', { heldBefore: calls.length === 1 ? p.withheld : [] });
    const request = await gate.seal({
      system: [system],
      prompt:
        id === 'relationships'
          ? packsParts(roles)
          : [today, 'Eligible lead refs: ' + [...leads].join(', '), ...packsParts(material)]
    });
    const r = await callAi<T>({
      ...request,
      agent,
      schema,
      effort: revealEffort(agent),
      ms: id === 'relationships' ? 45_000 : STORY_MS,
      recoverReveal:
        id === 'portrait'
          ? () => {
              const chapters = completedItems<ChapterOut>(
                partial,
                'chapters',
                PORTRAIT_SCHEMA.properties.chapters.items
              );
              if (!chapters.length) return null;
              // The intro and headline can refer to chapters that never arrived.
              return {
                chapters,
                open: '',
                lead: 0,
                suggestions: [],
                ask: '',
                close: '',
                headline: []
              };
            }
          : undefined,
      onLine: (e) => {
        const delta = revealDelta(e);
        if (!delta) return;
        if (call.firstTextAt === null) call.firstTextAt = since();
        partial += delta;
        onPartial?.(partial);
      }
    });
    call.doneAt = since();
    call.ok = r.ok;
    if (!r.ok && r.partial) {
      recovered = true;
      return r.partial;
    }
    if (!r.ok && id === 'portrait')
      hooks.onFailure?.(
        r.why === 'sign-in' ||
          r.why === 'limit' ||
          r.why === 'timeout' ||
          r.why === 'no-ledger' ||
          r.why === 'unreadable'
          ? r.why
          : 'failed'
      );
    call.tokens = r.ok ? (r.tokens ?? null) : null;
    return r.ok ? r.value : null;
  };

  const portrait = ask<Omit<PortraitOut, 'focus' | 'people'> & Opening>(
    'portrait',
    portraitSystem(hooks.study?.system),
    PORTRAIT_SCHEMA,
    (partial) => {
      if (openerAt === null && partial.includes('"chapters"')) {
        openerAt = since();
        hooks.onOpener?.();
      }
      const n = closedChapters(partial);
      while (chapterTimes.length < n) {
        chapterTimes.push(since());
        hooks.onChapter?.(chapterTimes.length);
      }
    }
  );
  const readings = roles.chars
    ? ask<{ people: RelationOut[] }>('relationships', RELATION_SYSTEM, RELATION_SCHEMA)
    : null;
  const [written, rolesRead] = await Promise.all([portrait, readings]);
  const proposed = written?.chapters?.reduce((n, c) => n + c.truths.length, 0) ?? 0;
  const reasons = rejectionCounts();
  function validate(kept: number) {
    const report = (fallback = false) =>
      validation('portrait', proposed, kept, recovered, reasons, fallback);
    if (!kept && !recovered && hooks.deferValidation) hooks.deferValidation(report);
    else report();
  }
  if (!written?.chapters?.length) {
    if (calls.find((c) => c.id === 'portrait')?.ok) {
      validate(0);
      hooks.onFailure?.('empty');
    }
    return null;
  }
  if (openerAt === null) {
    openerAt = since();
    hooks.onOpener?.();
  }
  const ends = bookends(written, leads);
  const corroborated = hooks.study?.verify(written);
  const pr = checkClaims(
    {
      chapters: written.chapters,
      headline: written.headline,
      focus: ends.focus,
      close: ends.close
    },
    new Set(p.momentTags),
    new Set(p.openTags ?? []),
    refs,
    corroborated,
    persons,
    reasons
  );
  hooks.study?.removeHeadings(pr);
  const relations = checkRelations(rolesRead?.people, p.cites, p.heard ?? {}, hooks.diagnostics);
  hooks.diagnostics?.record({
    step: 'writer',
    proposed,
    kept: pr.chapters.reduce((n, c) => n + c.truths.length, 0),
    proposedRoles: rolesRead?.people?.length ?? 0,
    acceptedRoles: relations.length
  });
  validate(pr.chapters.reduce((n, c) => n + c.truths.length, 0));
  if (!pr.chapters.length) {
    hooks.onFailure?.(recovered ? 'timeout' : 'rejected');
    return null;
  }
  // The AI sees people as "contact N"; the user's own screen shows who each one is. The Mirror's
  // insights are named as they are kept (`applyLook`).
  const reveal = renderRevealNames(
    assemble(ends.opener, pr, p.cites, agent.cli),
    await revealContactNames(),
    'packs',
    hooks.diagnostics
  );
  return {
    reveal,
    recovered,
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
 * chapter keeps its supported truths within the format's limits, in `CHAPTER_ORDER`; one left with
 * none goes. What the opener, the Mirror and the headline rest on follows each truth to its new
 * place, and a headline sentence that rested only on dropped truths goes.
 */
export function checkClaims(
  pr: PortraitOut,
  momentTags: ReadonlySet<string>,
  openTags: ReadonlySet<string> = new Set(),
  refs?: References,
  corroborated?: ReadonlySet<Truth>,
  persons?: ReadonlyMap<number, string>,
  reasons = rejectionCounts()
): PortraitOut {
  const reject = (why: keyof typeof reasons) => {
    reasons[why]++;
  };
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
  const usedExamples = new Set<number>();
  const spoken = new Set<string>();
  const mirrorLinks = new Set<string>();
  const normalized = (text: string) =>
    text
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
  const solid = new Set<string>();
  for (const id of CHAPTER_ORDER) {
    const c = pr.chapters.find((x) => x.id === id);
    if (!c) continue;
    // Only the broader reveal supplies a corroboration set. Allow room for a
    // fourth distinct scene without expanding the classic reveal or the Mirror.
    const limit = corroborated && id !== 'mirror' ? 4 : TRUTHS_MOST;
    const truths: Truth[] = [];
    c.truths.forEach((t, i) => {
      if (truths.length >= limit || (corroborated && placed.size >= STUDY_MAX_OBSERVATIONS))
        return reject('limit');
      if (guessesRelationship(t.spoken) || guessesRelationship(t.question?.text ?? ''))
        return reject('relationship');
      const receipts = new Set(t.because.map((b) => b.ref));
      const corroborates = corroborated?.has(t);
      // A tag for a different conversation would attach the observation and
      // any later correction to the wrong person in Memory.
      if (persons && t.about?.length) {
        const supported = new Set([...receipts].map((n) => persons.get(n ?? 0)));
        const about = t.about.filter((a) => !/^P\d+$/.test(tagOf(a)) || supported.has(tagOf(a)));
        if (!about.length) return reject('person');
        if (about.length !== t.about.length) t = { ...t, about };
      }
      const citesMoment = (t.about ?? []).some((a) => momentTags.has(tagOf(a)));
      const examples: number[] = [];
      let recurring = 0;
      let questionOnly = onMoments(t);
      if (refs) {
        for (const ref of receipts) {
          if (ref === undefined || !refs.has(ref)) return reject('citation');
          if (refs.get(ref) === 'example') examples.push(ref);
          else if (refs.get(ref) === 'subject') recurring++;
        }
        if (examples.some((ref) => usedExamples.has(ref))) return reject('reused');
        // A conversation heading and a quote from it do not corroborate one another.
        if (!receipts.size || (!recurring && examples.length)) questionOnly = true;
        if (
          id === 'mirror' &&
          (recurring < 2 ||
            examples.length ||
            citesMoment ||
            t.rests_on?.some((key) => !solid.has(key)))
        )
          return reject('unsupported');
      }
      if (questionOnly && !askOf(t)) return reject('unsupported');
      const subject = normalized(t.subject ?? '');
      if (subject && subjects.has(subject)) return reject('duplicate');
      if (corroborated) {
        const line = normalized(t.spoken);
        if (spoken.has(line)) return reject('duplicate');
        if (!line || !subject) return reject('missing');
        if (id === 'mirror') {
          const link = [...receipts].sort().join(',');
          if (mirrorLinks.has(link)) return reject('duplicate');
          mirrorLinks.add(link);
        }
        spoken.add(line);
      }
      if (subject) subjects.add(subject);
      for (const ref of examples) usedExamples.add(ref);
      const weak = (examples.length > 0 && !corroborates) || citesMoment;
      if ((!refs || recurring > 0) && !questionOnly && !weak && !askOf(t) && t.confidence !== 'low')
        solid.add(id + '-' + (i + 1));
      const confidence =
        questionOnly || askOf(t)
          ? 'low'
          : t.confidence === 'high' && (weak || (refs && recurring < 1))
            ? 'medium'
            : t.confidence;
      truths.push(marked({ ...t, confidence }));
      placed.set(`${id}-${i + 1}`, `${id}-${truths.length}`);
    });
    if (!truths.length) continue;
    const opener = (c.opener_rests_on ?? []).flatMap((n) => {
      const to = placed.get(`${id}-${n}`);
      return to ? [Number(to.slice(id.length + 1))] : [];
    });
    const supported =
      c.opener_rests_on?.length && c.opener_rests_on.every((n) => solid.has(id + '-' + n));
    const title =
      {
        people: 'Your people',
        work: 'Your work',
        love: 'Your interests',
        becoming: 'What is changing',
        mirror: 'The Mirror'
      }[id] ?? c.title;
    kept.push({
      ...c,
      ...((refs && !supported) || guessesRelationship(c.title) || guessesRelationship(c.opener)
        ? { title, opener: '', opener_rests_on: [] }
        : { opener_rests_on: [...new Set(opener)] }),
      truths
    });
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
    if (guessesRelationship(h.sentence)) return [];
    if (refs && (!h.rests_on?.length || h.rests_on.some((key) => !solid.has(key)))) return [];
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
 * Build the script from the opening, chapters and close. Each
 * truth's tags are read against `cites` (`Packs.cites`) into what its observation is about.
 */
export function assemble(
  o: OpenerOut | null,
  pr: PortraitOut | null,
  cites?: Readonly<Record<string, readonly string[]>>,
  generatedBy: AgentChoice['cli'] = 'claude'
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
    // Give a supported Mirror its own entrance even when its proposed bridge was dropped.
    if (id === 'mirror') {
      if (!truths.length) return;
      title = 'The Mirror';
      const bridge = opener.trim();
      opener = /\bmirror\b/i.test(bridge)
        ? bridge
        : ['I call this the Mirror.', bridge].filter(Boolean).join(' ');
    }
    const ids: string[] = [];
    truths.forEach((t, i) => {
      const oid = `${id}-${i + 1}`;
      ids.push(oid);
      observations.push({
        id: oid,
        claim: t.spoken,
        evidence: t.because.map((x) => ({ source: x.source, detail: `${x.when}: ${x.detail}` })),
        why: sourcesLine(
          t.because.map((x) => x.source),
          here
        ),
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
    if (opener.trim()) beat({ kind: 'chapter', chapterId: id, text: opener });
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
    generatedBy,
    createdAt: new Date().toISOString()
  };
}
