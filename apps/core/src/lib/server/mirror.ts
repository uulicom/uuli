import { providerMessage } from './ai/health.ts';
// The Mirror: patterns under what the user does (tensions, rhythms, what they start and do not
// finish), asked of their AI from the last summary and the reveal. Each insight is kept as a claim
// under its finding's handle (`formFindings`), so a "That's wrong" stays said look after look.
import type {
  AccessChoice,
  Claim,
  ClaimId,
  Evidence,
  LineStatus,
  RenderingPart,
  Reveal,
  SourceKind
} from '@uuli/contract';
import { SOURCE_KINDS } from '@uuli/contract';
import { memory } from '@uuli/memory';
import type { Words } from '../platform.ts';
import { NO_AI } from '#lib/no-ai.ts';
import { textLimit } from './mcp-grants.ts';
import { callAi } from './ai/call.ts';
import { openGate, type SealedRequest } from './gate/index.ts';
import { contactNames, withContactNames } from './gate/names.ts';
import { markGuess } from './picture/guess.ts';
import { TOLD_HEADING } from './recall/prompt.ts';
import { forgetsSoFar, inMirrorTurn } from './run-turn.ts';
import { toldSection } from './told.ts';
import { groundOn, topicNodes } from './truth/about.ts';
import { changeThatAdded } from './truth/bind.ts';
import { formFindings } from './truth/findings.ts';
import {
  correctedOf,
  ended,
  heldByYou,
  heldUnder,
  rendering,
  saidBefore,
  standing,
  type Replacement
} from './truth/now.ts';
import { FORGOTTEN_LINE } from './item-marks.ts';
import { rewriteStale } from './truth/rebuild.ts';
import { summaryLines } from './think.ts';
import { here } from './words.ts';

export interface Insight {
  claim: string;
  evidence: Evidence[];
  /** Why this follows from the evidence, in one line. */
  because: string;
  confidence: 'high' | 'medium' | 'low';
  /** A low-confidence insight is asked, not stated. */
  question?: string;
  /** The numbers of the reveal's lines it builds on, as the AI cited them. */
  rests_on?: number[];
  /** Those lines' claims, by id: what the insight rests on beside its own claim. */
  restsOn?: string[];
  /**
   * What it is about, by id, from its evidence: the topics it cites (`t:<id>`) or the ids of the
   * reveal line it came from. Never from its words.
   */
  about?: string[];
  /**
   * A Mirror chapter truth of the fast reveal: the reveal lines it rests on by observation id, its
   * own line first. `onLines` turns them into `restsOn` once the lines have claims.
   */
  lines?: string[];
}

/**
 * One insight of the latest look, as a screen shows it: the claim it became, with its status. Its
 * id is its finding's handle, the same look after look.
 */
export interface MirrorInsight {
  id: string;
  claim: string;
  evidence: Claim['receipts'];
  because: string;
  confidence: NonNullable<Claim['confidence']>;
  question?: string;
  status: LineStatus;
  /** What the user told Uuli in its place ("You corrected"), said back to them. */
  yourWords?: string;
  /** The claim it is kept as, so a press binds by id. */
  claimId?: string;
}

/** A Mirror insight the user said is not them, from any look. */
export interface CorrectedInsight {
  id: string;
  claim: string;
  yourWords?: string;
  /** The change that replaced it: Reopen is its Undo. Null when none can be taken back. */
  change: number | null;
}

export interface MirrorView {
  /** The latest look, in the order the AI gave it. */
  insights: MirrorInsight[];
  corrected: CorrectedInsight[];
  /** When the latest look was taken; null before the first. */
  createdAt: string | null;
  /** How many things the user told Uuli after it: the next look hears them, this one did not. */
  toldSince: number;
  tokens?: number;
}

/**
 * What the `mirror` setting keeps of the latest look: each insight's handle and what only the look
 * has. The claim, evidence, confidence and status live on the claim.
 */
interface Look {
  look: { id: string; because: string; question?: string }[];
  createdAt: string;
  tokens?: number;
}

/** The writer of every Mirror claim. */
const MIRROR = 'uuli.mirror';

export const mirrorSystem = (
  w: Words
): string => `You are Uuli, holding up a mirror. You know this person from their own ${w.computer}: what they do, read, search, make, watch, listen to and build, and when. Tell them five things their world says about them that they might not see themselves.

Rules:
1. Not facts they already know ("you code a lot"), but what the pattern underneath says: a tension between two things they do, a rhythm they may not notice, what is growing and what is fading, what they research and never start or start and never finish, where their attention goes versus where they say it goes, a strength the evidence shows that they may undervalue.
2. Every insight cites specific evidence with numbers from what you are given, and says in one line why it follows.
3. Kind and honest, never flattering, never a diagnosis. No armchair psychology about health, mood, relationships, money, family or anything a guardrail category covers. No guesses about other people. Name how someone is related to them only in the words what you are given uses for that person; never infer "partner", "friend" or any other tie.
4. Anything what you are given marks as stopped, given up or ended is in the past: say they "used to" do it, never that they still do.
5. A speculative insight gets confidence "low" and a "question" that asks it instead of stating it.
6. Plain words, second person, no em-dashes, no hype.
7. If you are given earlier insights, find new angles; do not repeat them.
8. What is under "${TOLD_HEADING}" is theirs, and true. Where it differs from anything else you are given (who someone is, a time of day, what they still do), theirs wins: build on their version and never state the other. Never say a claim marked not true again, in any wording, and never hand their own words back to them as a new insight.
9. Each insight gives "rests_on": the numbers of the lines under "What the reveal already told them" that it builds on, or none.
10. Each insight gives "about": the ids of the topics it rests on, as the topic lines give them ("topic-3f2a"), or none.`;
const SYSTEM = mirrorSystem(here);

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['insights'],
  properties: {
    insights: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['claim', 'evidence', 'because', 'confidence'],
        properties: {
          claim: { type: 'string' },
          evidence: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['source', 'detail'],
              properties: {
                source: { type: 'string', enum: [...SOURCE_KINDS] },
                detail: { type: 'string' }
              }
            }
          },
          because: { type: 'string' },
          confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
          question: { type: 'string' },
          rests_on: { type: 'array', items: { type: 'integer' } },
          about: { type: 'array', items: { type: 'string' } }
        }
      }
    }
  }
};

/** The key the latest look is built under: one part per insight, resting on what it cites. */
export const MIRROR_LOOK = 'mirror:look';

/** What the user told Uuli in a claim's place, said back to them, when they gave words. */
const toldIn = (rs: readonly Replacement[]): { yourWords?: string } => {
  const words = rs
    .filter((r) => r.mine && r.worded)
    .map((r) => r.text)
    .join(' ');
  return words ? { yourWords: words } : {};
};

/**
 * How many lines the user told Uuli after `at`, read through the truth layer: their own claims
 * that stand. A look taken before them could not hear them.
 */
async function toldAfter(at: string): Promise<number> {
  const mine = await standing({ sources: ['you'] });
  return mine.filter((c) => c.saidAt > at).length;
}

/**
 * The latest look and every Mirror insight the user corrected, read through the truth layer: each
 * insight by its claim and the look's rendering. An insight shows while every claim it rests on
 * stands; one the user replaced shows what they told Uuli; one resting on a reveal line that
 * changed waits for its rebuild.
 */
export async function mirrorView(): Promise<MirrorView> {
  const mem = await memory();
  const stored = await mem.getSetting<Partial<Look>>('mirror');
  // A setting with no `look` counts as no look yet.
  const saved = Array.isArray(stored?.look) ? (stored as Look) : null;
  const held = await heldUnder((saved?.look ?? []).map((l) => l.id));
  const built = await rendering(MIRROR_LOOK);
  const parts = new Map((built?.parts ?? []).flatMap((p) => (p.id ? [[p.id, p] as const] : [])));
  const insights = (saved?.look ?? []).flatMap((l): MirrorInsight[] => {
    const h = held.get(l.id);
    if (!h) return [];
    const part = parts.get(l.id);
    const replaced = h.claim.status === 'superseded';
    // Resting on a line that changed: hidden until it is written again.
    if (!replaced && part && !part.stands) return [];
    return [
      {
        id: l.id,
        claim: part?.stands ? part.text : h.claim.text,
        evidence: h.claim.receipts,
        because: l.because,
        confidence: h.claim.confidence ?? 'medium',
        ...(l.question ? { question: l.question } : {}),
        status: replaced ? 'corrected' : 'heard',
        ...(replaced ? toldIn(h.replacedBy) : {}),
        claimId: h.claim.id
      }
    ];
  });
  const corrected: CorrectedInsight[] = [];
  for (const h of await correctedOf([MIRROR])) {
    // A forgotten insight is not shown as corrected: it is gone (`item-privacy.ts`).
    if (h.replacedBy.every((r) => r.text === FORGOTTEN_LINE)) continue;
    corrected.push({
      id: h.claim.handle ?? h.claim.id,
      claim: h.claim.text,
      ...toldIn(h.replacedBy),
      change: await changeThatAdded(h.replacedBy[0].claim)
    });
  }
  return {
    insights,
    corrected,
    createdAt: saved?.createdAt ?? null,
    toldSince: saved ? await toldAfter(saved.createdAt) : 0,
    ...(saved?.tokens !== undefined ? { tokens: saved.tokens } : {})
  };
}

/**
 * The fast reveal's Mirror insights on the reveal as it was formed: each rests on the claims of the
 * lines it names (`Insight.lines`). One whose own line, or a line it builds on, the user already
 * replaced (dropped from the formed reveal) says a corrected thing, so it is left out.
 */
export function onLines(insights: Insight[], reveal: Pick<Reveal, 'observations'>): Insight[] {
  const claimOf = new Map(reveal.observations.map((o) => [o.id, o.claimId ?? null]));
  return insights.flatMap(({ lines, ...i }) => {
    if (!lines?.length) return [i];
    if (lines.some((id) => !claimOf.has(id))) return [];
    const claims = lines.flatMap((id) => (claimOf.get(id) ? [claimOf.get(id) as string] : []));
    return [{ ...i, restsOn: [...new Set([...(i.restsOn ?? []), ...claims])] }];
  });
}

/**
 * What each insight rests on and is about, by id (`groundOn`). It is about what its evidence names
 * and what the reveal lines it cites are about; it rests on those lines, and on every standing
 * reveal line about the same thing, so a correction to any of them hides it until it is written
 * again (stale early, never late).
 */
async function grounded(insights: Insight[]): Promise<Insight[]> {
  const out: Insight[] = [];
  for (const i of insights) {
    const g = await groundOn(i.restsOn ?? [], i.about ?? [], 'uuli.reveal');
    out.push({ ...i, about: g.about, restsOn: g.restsOn });
  }
  return out;
}

/**
 * Keeps a look: each insight becomes a Mirror claim, continuing the earlier insight about the same
 * thing by its handle (`formFindings`); an earlier one not made again is retired. Insights the user already replaced, and duplicate ids, are
 * left out. The look is built as text (`MIRROR_LOOK`): each insight rests on its own claim, the
 * reveal lines it cites and the reveal lines about the same thing (`grounded`). Takes no turn:
 * `askMirror` calls it in the Mirror's turn.
 */
export async function applyLook(
  insights: Insight[],
  at: string,
  tokens?: number
): Promise<MirrorView> {
  const mem = await memory();
  // The AI sees people as "contact N"; the Mirror shows the user who each one is.
  insights = await grounded(withContactNames(insights, await contactNames()));
  const ids = await formFindings(
    MIRROR,
    insights.map((i) => ({
      text: i.claim,
      about: i.about ?? [],
      confidence: i.confidence,
      receipts: i.evidence.map(({ source, detail }) => ({ source, detail }))
    })),
    new Date(at)
  );
  const held = await heldUnder(ids.filter((id): id is string => !!id));
  const look: Look['look'] = [];
  const parts: RenderingPart[] = [];
  const taken = new Set<string>();
  insights.forEach((i, n) => {
    const id = ids[n];
    const h = id ? held.get(id) : undefined;
    // Named by a never-store rule, or said again after the user replaced it: left out.
    if (!id || taken.has(id) || h?.claim.status === 'superseded') return;
    taken.add(id);
    look.push({ id, because: i.because, ...(i.question ? { question: i.question } : {}) });
    if (h)
      // The look's own words: a reworded insight keeps its claim's id and says it as it is now.
      parts.push({
        id,
        text: i.claim,
        rests_on: [h.claim.id, ...new Set((i.restsOn ?? []) as ClaimId[])]
      });
  });
  const saved: Look = { look, createdAt: at, ...(tokens !== undefined ? { tokens } : {}) };
  await mem.setSetting('mirror', saved);
  await mem.setRendering({
    key: MIRROR_LOOK,
    parts,
    builtSeq: await mem.truthSeq(),
    builtAt: at
  });
  return mirrorView();
}

/** Writes the latest look's insights again once a reveal line they cite changed (`rebuild.ts`). */
export async function rebuildMirror(key: string): Promise<void> {
  await rewriteStale(key, {
    exit: 'mirror',
    what: 'the Mirror, what their world says about them',
    ownClaim: true
  });
}

/** What a look sends, sealed by the Mirror's gate, and how many lines it drew from memory. */
export interface MirrorPrompt {
  request: SealedRequest<'mirror'>;
  pieces: number;
  /** The claim behind each numbered reveal line, by its number less one: what an insight cites. */
  cites: (ClaimId | null)[];
}

/**
 * Exactly the request a look sends: the last summary, what the reveal said, earlier insights to
 * move past, and what the user told Uuli. Every line passes the Mirror's gate.
 */
export async function mirrorPrompt(): Promise<MirrorPrompt> {
  const mem = await memory();
  const gate = await openGate('mirror');
  const found = await summaryLines(gate, (await mem.getSetting<string>('summary')) ?? '');
  // The reveal's lines as they stand, and those that ended; never the headline's sentences.
  const lines = { sources: ['uuli.reveal'], slots: [null] };
  const revealed = [...(await standing(lines)), ...(await ended(lines))].filter(
    (c) => !c.handle?.startsWith('headline:')
  );
  // Retired insights too, so the Mirror moves past everything it said before.
  const earlier = await saidBefore({ sources: [MIRROR], slots: [null] });
  const listed = async (heading: string, texts: string[]) => {
    const kept = await gate.keep(texts.map((text) => ({ text: `- ${text}` })));
    return { heading, lines: kept };
  };
  // A reveal line the user has not said still holds is marked as a guess, so the Mirror never
  // treats it as said. Each line is numbered, so an insight cites the claims it builds on.
  const yours = await heldByYou(revealed.map((c) => c.id));
  const shown = await gate.keep(
    revealed.map((c) => ({
      text: markGuess({ text: c.text, standing: yours.has(c.id) ? 'confirmed' : 'sure' }),
      claim: c.status === 'standing' ? c.id : null
    }))
  );
  const reveal = {
    heading: 'What the reveal already told them',
    lines: shown.map((l, n) => ({ ...l, text: `- [${n + 1}] ${l.text}` }))
  };
  const cites = shown.map((l) => (l as { claim?: ClaimId | null }).claim ?? null);
  const before = await listed(
    'Earlier insights (find new angles)',
    earlier.map((c) => c.text)
  );
  const told = await toldSection(gate);
  const request = await gate.seal({
    system: [SYSTEM],
    prompt: [
      `What Uuli found on this ${here.computer}:`,
      { lines: found },
      reveal,
      before,
      told,
      'Five insights.'
    ]
  });
  const pieces = found.filter((l) => l.trim()).length + reveal.lines.length + before.lines.length;
  return { request, pieces, cites };
}

/**
 * What the Mirror says when a Forget finished while the user's AI was answering, so the answer
 * may rest on what was forgotten. The words are held for the designer.
 */
export const LOOK_AGAIN = 'You forgot a source while Uuli was looking. Look again.';

/**
 * Ask for five new insights and keep them as the latest look. Reads in the Mirror's turn
 * (`run-turn.ts`), asks the AI outside it, and writes only if no Forget ran since the read.
 */
export async function askMirror(): Promise<MirrorView | { error: string }> {
  const mem = await memory();
  const choice = await mem.getSetting<AccessChoice>('access');
  if (!choice?.agent) return { error: NO_AI };
  if (await textLimit(choice, choice.agent))
    return { error: 'The Mirror needs full text to look for patterns in your saved information.' };
  const read = await inMirrorTurn(async () =>
    (await mem.getSetting<string>('summary')) && (await mem.latestReveal())
      ? { prompt: await mirrorPrompt(), forgets: forgetsSoFar() }
      : null
  );
  if (!read) return { error: 'Run Get to know me first.' };
  const topics = new Set((await mem.nodes({ type: 'topic' })).map((n) => n.id.replace(/^t:/, '')));
  const answer = await callAi<{ insights: Insight[] }>({
    ...read.prompt.request,
    agent: choice.agent,
    schema: SCHEMA,
    ms: 240_000,
    pieces: read.prompt.pieces
  });
  if (!answer.ok) return { error: providerMessage(choice.agent, answer.why) };
  const view = await inMirrorTurn(async () =>
    forgetsSoFar() === read.forgets
      ? applyLook(
          answer.value.insights.slice(0, 5).map(({ rests_on, ...i }) => ({
            ...i,
            // The topics it cites, by the ids the summary gave them; nothing else the AI wrote.
            about: topicNodes(i.about, topics),
            evidence: i.evidence.filter((e) => SOURCE_KINDS.includes(e.source as SourceKind)),
            // The numbered reveal lines it cites, as their claims.
            restsOn: (rests_on ?? []).flatMap((n) => {
              const c = read.prompt.cites[n - 1];
              return c ? [c] : [];
            })
          })),
          new Date().toISOString(),
          answer.tokens ?? undefined
        )
      : null
  );
  return view ?? { error: LOOK_AGAIN };
}
