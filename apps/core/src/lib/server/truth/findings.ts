// What the reveal, the Mirror and topics form, kept as claims through `apply` and found again run
// after run (docs/decisions/2026-12-07_one-truth-layer.md). A finding is found again by what it is
// about and its evidence, a topic by its keywords: never by its sentence words. Every claim of one
// finding shares its handle, so a line the user corrected stays corrected when the next run forms
// it again in other words, and Undo of the correction brings it back.
import { createHash, randomUUID } from 'node:crypto';
import {
  DAY_MS,
  type Claim,
  type ClaimSource,
  type Confidence,
  type EventId,
  type SubjectId
} from '@uuli/contract';
import { decideText, rulesFor } from '@uuli/funnel';
import { memory, type NodeRow } from '@uuli/memory';
// `similarity` is a plain dot product; `embed` loads the model only when it is called.
import { embed, similarity } from '@uuli/models';
import { stableAbout } from './about.ts';
import { apply, type NewClaim, type TruthOp } from './apply.ts';

/** One line the reveal or the Mirror forms, with what it is about by id and its evidence. */
export interface Finding {
  text: string;
  /** Ids from its evidence (`about.ts`); a topic node is read as its topic. */
  about: readonly string[];
  confidence: Confidence;
  receipts: { source: string; detail: string }[];
  /** The reveal's bucket for it, a key the next run compares; none for a Mirror insight. */
  bucket?: string;
  /**
   * The events it was formed from (`<source>:<id>`, as a list item's `evidence` names them), so a
   * correction of it reaches what was built on the same messages.
   */
  evidence?: readonly string[];
  /**
   * The handle of the earlier finding this line continues, as the writer's AI named it from the
   * findings it was shown. Checked: with one this writer does not hold, the line is a new finding.
   */
  continues?: string;
}

/** A finding's handle: random, kept by every claim formed for it. */
const newFinding = () => `finding:${randomUUID()}`;

/**
 * How much of what two findings are about must be shared (of all the ids either names) for them
 * to be one finding. Half, so a line that widened by one id still continues.
 */
export const SAME_FINDING = 0.5;

/** Where a finding or topic stands: up, corrected by the user, or gone (retired or ended). */
type State = 'standing' | 'corrected' | 'gone';

/** One writer's earlier finding or topic: all its claims, oldest first. */
interface Held {
  handle: string;
  claims: Claim[];
  state: State;
  /** The claim the chain stands on: the first not retired for a later one. */
  head: Claim;
  about: Set<string>;
  sources: Set<string>;
  keys: string[];
}

/** Each handle's claims, as one chain: a claim retired for a later one gives way (`heldUnder`). */
function chains(claims: Claim[]): Map<string, Held> {
  const by = new Map<string, Claim[]>();
  for (const c of claims)
    if (c.handle && c.status !== 'undone') by.set(c.handle, [...(by.get(c.handle) ?? []), c]);
  const out = new Map<string, Held>();
  for (const [handle, cs] of by) {
    let at = 0;
    while (cs[at].status === 'retired' && at < cs.length - 1) at++;
    const head = cs[at];
    const state: State =
      head.status === 'standing' || head.status === 'contested'
        ? 'standing'
        : head.status === 'superseded'
          ? 'corrected'
          : 'gone';
    out.set(handle, {
      handle,
      claims: cs,
      state,
      head,
      about: new Set(cs.flatMap((c) => c.about)),
      sources: new Set(cs.flatMap((c) => c.receipts.map((r) => r.source))),
      keys: cs.at(-1)?.keys ?? []
    });
  }
  return out;
}

const jaccard = (a: ReadonlySet<string>, b: ReadonlySet<string>): number => {
  const union = new Set([...a, ...b]).size;
  return union ? [...a].filter((x) => b.has(x)).length / union : 0;
};

/**
 * How well a new line continues an earlier finding, or null when it does not. Both about ids:
 * at least `SAME_FINDING` of them shared, the same bucket breaking ties. Neither about anything by
 * id: only the same text, exactly (`normalized`), in the same bucket. A bucket or the kinds of
 * evidence are no id: two lines from the same pages in one bucket may say two things (eval 12). No
 * meaning is compared.
 */
export function continues(
  line: { about: readonly string[]; text: string; bucket?: string },
  held: { about: ReadonlySet<string>; head: Pick<Claim, 'text'>; keys: readonly string[] }
): number | null {
  const bucket = held.keys.find((k) => k.startsWith('bucket:'))?.slice('bucket:'.length);
  const sameBucket = !!line.bucket && line.bucket === bucket;
  if (line.about.length && held.about.size) {
    const j = jaccard(new Set(line.about), held.about);
    return j >= SAME_FINDING ? 2 + j + (sameBucket ? 0.5 : 0) : null;
  }
  if (line.about.length || held.about.size || !sameBucket) return null;
  return normalized(line.text) === normalized(held.head.text) ? 1 : null;
}

/** The source kind a claim was read from, when its receipts name only one, for Forget. */
const originOf = (receipts: { source: string }[]): string | null => {
  const kinds = [...new Set(receipts.map((r) => r.source))];
  return kinds.length === 1 ? kinds[0] : null;
};

/**
 * Keeps one writer's findings as claims and gives each line's handle, in order. A new line whose
 * words the user said are not right gets the replaced copy's handle, so the caller leaves it out.
 * Each line continues the earlier finding its writer's AI named (`Finding.continues`, a handle
 * this writer holds), else the one it best matches by ids, or by the same text when neither is
 * about an id (`continues`), one each: one that stands keeps its claim, now in this run's words,
 * and widens what it is about; one the user corrected stays corrected, and the caller leaves the
 * line out; one gone is formed again under its handle. A new line is a new finding. An earlier
 * finding no line continued is retired. One action. No meaning and no words are compared.
 */
export async function formFindings(
  source: 'uuli.reveal' | 'uuli.mirror',
  lines: readonly Finding[],
  at = new Date()
): Promise<string[]> {
  const mem = await memory();
  // A line the user said is not right, in any copy, is never formed again (round 2, Shape B): with
  // no earlier finding of its own to continue, it is given the handle of the replaced copy, so the
  // caller leaves it out as it leaves out a corrected one.
  const { rejectedTexts } = await import('./held-about.ts');
  const rejected = await rejectedTexts();
  const replacedCopy = new Map<string, string>();
  if (lines.some((l) => rejected.has(normalized(l.text))))
    for (const c of await mem.claims({ statuses: ['superseded'] }))
      if (c.slot === null && c.handle && rejected.has(normalized(c.text)))
        replacedCopy.set(normalized(c.text), c.handle);
  const abouts = await Promise.all(lines.map((l) => stableAbout(l.about)));
  // Every claim of the writer has a handle; one from before findings had `belief:` handles.
  const held = chains(await mem.claims({ sources: [source] }));
  // Every pair that continues, best first; then the earlier finding first. A handle the AI named
  // goes before any match by ids.
  const pairs = lines.flatMap((l, i) =>
    [...held.values()].flatMap((h) => {
      if (l.continues) return l.continues === h.handle ? [{ i, h, score: 10 }] : [];
      const score = continues({ about: abouts[i], text: l.text, bucket: l.bucket }, h);
      return score === null ? [] : [{ i, h, score }];
    })
  );
  pairs.sort((a, b) => b.score - a.score || a.h.claims[0].seq - b.h.claims[0].seq || a.i - b.i);
  const matched = new Map<number, Held>();
  const used = new Set<string>();
  for (const { i, h } of pairs) {
    if (matched.has(i) || used.has(h.handle)) continue;
    matched.set(i, h);
    used.add(h.handle);
  }
  const ops: TruthOp[] = [];
  const widen: { id: string; ids: string[] }[] = [];
  const reword: { id: string; text: string }[] = [];
  const cite: { id: string; events: string[] }[] = [];
  const handles = lines.map((l, i): string => {
    const h = matched.get(i);
    if (h?.state === 'corrected') return h.handle;
    const copy = h ? undefined : replacedCopy.get(normalized(l.text));
    if (copy) return copy;
    if (h?.state === 'standing') {
      const wider = abouts[i].filter((id) => !h.head.about.includes(id));
      if (wider.length) widen.push({ id: h.head.id, ids: wider });
      const events = (l.evidence ?? []).filter((e) => !h.head.evidence.includes(e as EventId));
      if (events.length) cite.push({ id: h.head.id, events });
      // The claim says what the screen shows: this run's words, so a correction is compared with
      // them and "Not right?" ticks their sentences.
      if (h.head.text !== l.text) reword.push({ id: h.head.id, text: l.text });
      return h.handle;
    }
    const handle = h?.handle ?? newFinding();
    ops.push({ op: 'add', claim: findingClaim(source, l, abouts[i], handle, at) });
    return handle;
  });
  for (const h of held.values())
    if (h.state === 'standing' && !used.has(h.handle))
      for (const c of h.claims)
        if (c.source === source && (c.status === 'standing' || c.status === 'contested'))
          ops.push({ op: 'retire', target: c.id });
  // Widening what a claim is about or was formed from, or saying it in newer words, is no status
  // or link, so it is no part of the action.
  for (const w of widen) await mem.widenAbout(w.id, w.ids);
  for (const r of reword) await mem.rewordClaim(r.id, r.text);
  for (const c of cite)
    await mem.db.query(
      `update claims set evidence = (select array_agg(distinct e) from unnest(evidence || $2::text[]) e)
       where id = $1`,
      [c.id, c.events]
    );
  if (ops.length) await apply(source.slice('uuli.'.length), ops, { now: at });
  return handles;
}

function findingClaim(
  source: ClaimSource,
  l: Finding,
  about: SubjectId[],
  handle: string,
  at: Date
): NewClaim {
  return {
    subject: 'self',
    about,
    text: l.text,
    source,
    origin: originOf(l.receipts),
    force: l.confidence === 'low' ? 'tentative' : 'states',
    bound: 'sure',
    confidence: l.confidence,
    receipts: l.receipts,
    saidAt: at.toISOString(),
    validFrom: at.toISOString(),
    handle,
    keys: l.bucket ? [`bucket:${l.bucket}`] : null,
    evidence: [...new Set(l.evidence ?? [])] as EventId[]
  };
}

// Topics.

/** A topic quiet for longer than this many days is an interest that ended. */
export const ENDED_AFTER_DAYS = 60;

/** How many of their top three keywords two topics share to be one interest by keywords alone. */
export const SAME_INTEREST_SHARED = 2;

/**
 * How close in meaning (cosine) two topics' lines must be to be one interest when they share only
 * one keyword. Set just above where two different interests came.
 */
export const SAME_TOPIC = 0.9;

/** Lowercase, letters and digits only, single spaces: the form keywords are compared in. */
export function normalized(words: string): string {
  return words
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** A new topic's id, from its top keywords: `topic:<16 hex>` is its subject. */
export const topicId = (keywords: readonly string[]): string =>
  createHash('sha1').update(keywords.join(' ')).digest('hex').slice(0, 16);

/** One interest a topics pass forms, and the topic node it came from. */
export interface TopicLine {
  /** The topic's id: `topic:<id>` is its subject and its handle. */
  id: string;
  text: string;
  /** Its top three keywords, normalized and sorted: the next pass compares them. */
  keywords: string[];
  sources: string[];
  first: string;
  last: string | null;
  /** Quiet for over `ENDED_AFTER_DAYS`. */
  ended: boolean;
  node: string;
}

const dateFact = (facts: Record<string, unknown>, key: 'first' | 'last'): string | null =>
  typeof facts[key] === 'string' ? (facts[key] as string) : null;

/** One interest per named topic node; hidden ones and ones with no keywords are left out. */
export function topicLines(topics: readonly NodeRow[], now: Date): TopicLine[] {
  return topics.flatMap((t): TopicLine[] => {
    if (t.hidden || t.tokens.length === 0) return [];
    const last = dateFact(t.facts, 'last');
    const keywords = t.tokens.slice(0, 3).map(normalized).sort();
    return [
      {
        id: topicId(keywords),
        text: `Into ${t.label}`,
        keywords,
        sources: String(t.facts.sources ?? '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        first: dateFact(t.facts, 'first') ?? now.toISOString(),
        last,
        ended: last !== null && now.getTime() - Date.parse(last) > ENDED_AFTER_DAYS * DAY_MS,
        node: t.id
      }
    ];
  });
}

const sharedKeywords = (a: readonly string[], b: readonly string[]) =>
  a.filter((k) => b.includes(k)).length;

/**
 * Whether topics sharing this many keywords need their meaning to match to be one interest.
 * Sharing none never carries, so a correction never moves onto a topic named alike.
 */
const byMeaningOnly = (shared: number) => shared > 0 && shared < SAME_INTEREST_SHARED;

/** An earlier topic as the next pass matches it: its id, since when, its keywords. */
export interface HeldTopic {
  id: string;
  since: string;
  keywords: string[];
}

/** Topic line vectors: the new lines' by their place in `next`, the earlier ones' by id. */
export interface TopicVectors {
  next: ReadonlyMap<number, number[]>;
  held: ReadonlyMap<string, number[]>;
}

/**
 * Gives each new topic the id of the earlier one it continues: one sharing `SAME_INTEREST_SHARED`
 * keywords, or fewer and at `SAME_TOPIC` in meaning. Its own id first, since each earlier id is
 * used once per pass; then most shared keywords, closer meaning, earlier `since`, lower id.
 */
export function carryTopicIds<T extends { id: string; keywords: string[] }>(
  next: T[],
  held: HeldTopic[],
  vectors?: TopicVectors
): T[] {
  const closeness = (i: number, id: string) => {
    const a = vectors?.next.get(i);
    const b = vectors?.held.get(id);
    return a && b ? similarity(a, b) : null;
  };
  const pairs = next.flatMap((t, i) =>
    held.map((h) => ({
      i,
      h,
      own: h.id === t.id,
      shared: sharedKeywords(t.keywords, h.keywords),
      score: closeness(i, h.id)
    }))
  );
  pairs.sort(
    (a, b) =>
      Number(b.own) - Number(a.own) ||
      b.shared - a.shared ||
      (b.score ?? -1) - (a.score ?? -1) ||
      Date.parse(a.h.since) - Date.parse(b.h.since) ||
      (a.h.id < b.h.id ? -1 : a.h.id > b.h.id ? 1 : 0) ||
      a.i - b.i
  );
  const idOf = new Map<number, string>();
  const used = new Set<string>();
  for (const { i, h, own, shared, score } of pairs) {
    const close = byMeaningOnly(shared) && score !== null && score >= SAME_TOPIC;
    if (!own && shared < SAME_INTEREST_SHARED && !close) continue;
    if (idOf.has(i) || used.has(h.id)) continue;
    idOf.set(i, h.id);
    used.add(h.id);
  }
  return next.map((t, i) => ({ ...t, id: idOf.get(i) ?? t.id }));
}

/** Every topic's claims, by its subject: its handle, also for a claim kept before findings. */
async function heldTopics(): Promise<Map<string, Held>> {
  const all = await (await memory()).claims({ sources: ['uuli.topics'] });
  return chains(
    all.filter((c) => c.subject.startsWith('topic:')).map((c) => ({ ...c, handle: c.subject }))
  );
}

/**
 * One topics pass, as claims: each named topic continues the earlier one it matches
 * (`carryTopicIds`) and keeps its claim, with its keywords moved; a topic quiet past
 * `ENDED_AFTER_DAYS` ends, and one first seen already quiet that long is formed and ended at once,
 * so a correction that names it binds; one gone and back is formed again; one the user corrected stays so. An
 * earlier topic not formed again ends only when every source it rests on was read in full
 * (`readInFull`): a partial read may only have missed it. Each topic node keeps its topic's id
 * (`facts.topic`), so a line that cites it is about the same topic run after run. One action.
 */
export async function formTopics(
  nodes: readonly NodeRow[],
  now: Date,
  readInFull: ReadonlySet<string>
): Promise<TopicLine[]> {
  const mem = await memory();
  const lines = topicLines(nodes, now);
  const held = await heldTopics();
  const earlier: HeldTopic[] = [...held.values()].map((h) => ({
    id: h.handle.slice('topic:'.length),
    since: h.claims[0].validFrom ?? h.claims[0].saidAt,
    keywords: h.keys
  }));
  // Only a line that may carry by meaning alone is embedded, with the earlier lines it meets.
  const meet = lines.flatMap((t, i) =>
    earlier
      .filter((h) => byMeaningOnly(sharedKeywords(t.keywords, h.keywords)))
      .map((h) => ({ i, h }))
  );
  const askNext = [...new Set(meet.map((m) => m.i))];
  const askHeld = [...new Set(meet.map((m) => m.h.id))];
  const textOf = (id: string) => held.get(`topic:${id}`)?.head.text ?? '';
  const vectors = meet.length
    ? await embed([...askNext.map((i) => lines[i].text), ...askHeld.map(textOf)])
    : [];
  const carried = carryTopicIds(lines, earlier, {
    next: new Map(askNext.map((i, k) => [i, vectors[k]])),
    held: new Map(askHeld.map((id, k) => [id, vectors[askNext.length + k]]))
  });
  const ops: TruthOp[] = [];
  const formed = new Set<string>();
  // A topic first seen already over is kept as ended, so a Topic Memory shows has a claim a
  // correction binds to (eval 14, Noor: "I don't do parkrun any more" named a topic with none).
  const endedFirst = new Set<string>();
  for (const t of carried) {
    const subject = `topic:${t.id}` as const;
    formed.add(subject);
    const h = held.get(subject);
    // The keywords move with the topic, so the next pass compares with these.
    if (h) await mem.reviseClaim(h.claims.at(-1)!.id, { keys: t.keywords });
    if (h?.state === 'corrected') continue;
    if (h?.state === 'standing') {
      if (t.ended) for (const c of standingOf(h)) ops.push({ op: 'end', target: c.id });
      continue;
    }
    if (t.ended && h) continue;
    if (t.ended) endedFirst.add(subject);
    ops.push({
      op: 'add',
      claim: {
        subject,
        text: t.text,
        source: 'uuli.topics',
        origin: t.sources.length === 1 ? t.sources[0] : null,
        force: 'states',
        bound: 'sure',
        confidence: 'medium',
        receipts: t.sources.map((source) => ({ source, detail: t.text.slice('Into '.length) })),
        saidAt: now.toISOString(),
        validFrom: t.first,
        handle: subject,
        keys: t.keywords
      }
    });
  }
  for (const h of held.values())
    if (
      !formed.has(h.handle) &&
      h.state === 'standing' &&
      [...h.sources].every((s) => readInFull.has(s))
    )
      for (const c of standingOf(h)) ops.push({ op: 'end', target: c.id });
  if (ops.length) {
    const done = await apply('topics', ops, { now });
    const ending = endedFirst.size
      ? (await mem.claims({ ids: done.added })).filter((c) => endedFirst.has(c.subject))
      : [];
    if (ending.length)
      await apply(
        'topics',
        ending.map((c) => ({ op: 'end' as const, target: c.id })),
        { now }
      );
  }
  for (const t of carried)
    await mem.db.query(
      `update nodes set facts = coalesce(facts, '{}'::jsonb) || jsonb_build_object('topic', $2::text)
       where id = $1 and type = 'topic'`,
      [t.node, t.id]
    );
  return carried;
}

const standingOf = (h: Held) =>
  h.claims.filter(
    (c) => c.source === 'uuli.topics' && (c.status === 'standing' || c.status === 'contested')
  );

/**
 * Deletes every reveal, Mirror and topic finding the secrets check names by its words, whatever
 * its status: all its claims go. Run after the check's switch changes, so it reaches what Uuli
 * already formed. Gives how many findings went.
 */
export async function purgeNamedFindings(): Promise<number> {
  const mem = await memory();
  const all = await mem.claims({ sources: ['uuli.reveal', 'uuli.mirror', 'uuli.topics'] });
  const keyOf = (c: Claim) => (c.source === 'uuli.topics' ? c.subject : (c.handle ?? c.id));
  const day = rulesFor('day', await mem.guardrails());
  const named = new Set(
    all.filter((c) => decideText({ text: c.text, handles: [] }, day).action === 'drop').map(keyOf)
  );
  if (!named.size) return 0;
  await mem.deleteClaims(all.filter((c) => named.has(keyOf(c))).map((c) => c.id));
  return named.size;
}
