// The only writer of what stands (docs/decisions/2026-12-07_one-truth-layer.md): new claims, their
// status and their links, each action in one transaction with its `truth_changes` row, and
// `undo`, which puts back everything one action reached. One action at a time.
import { randomUUID } from 'node:crypto';
import type {
  Claim,
  ClaimBound,
  ClaimForce,
  ClaimId,
  ClaimLink,
  ClaimSource,
  ClaimStatus,
  Confidence,
  EventId,
  JsonValue,
  Slot,
  SubjectId,
  WordsBy
} from '@uuli/contract';
import { looksLikeOneTimeCode } from '@uuli/funnel';
import { memory, type ClaimInput, type Memory, type TruthWrite } from '@uuli/memory';
import { judge } from '../core/door.ts';
import { basesOf } from './base.ts';
import { IN_PLAY, settle, type Base } from './settle.ts';
import { isSlot, isSubject, slotFits, subjectKind, validSlotValue } from './slots.ts';

/** A claim to add. Its id, status and write order are the store's. */
export interface NewClaim {
  subject: SubjectId;
  about?: string[];
  slot?: Slot | null;
  value?: JsonValue | null;
  text: string;
  words?: string | null;
  wordsBy?: WordsBy | null;
  source: ClaimSource;
  origin?: string | null;
  force: ClaimForce;
  bound: ClaimBound;
  saidAt?: string;
  validFrom?: string | null;
  validTo?: string | null;
  question?: string | null;
  confidence?: Confidence | null;
  evidence?: EventId[];
  receipts?: { source: string; detail: string }[];
  /** The writer's own name for what it formed (`Claim.handle`). */
  handle?: string | null;
  /** The writer's own keys for finding it again (`Claim.keys`). */
  keys?: string[] | null;
}

/**
 * One operation of an action. `add`: a new claim; on a slot, `settle` decides whether it stands.
 * `supersede`: a new claim that replaces `target` (and each of `also`, so one correction that names
 * two lines is one claim); only the user's word replaces anything, and one of Uuli's writers
 * replaces only Uuli's, else it contests. `answer`: a reply to a question claim.
 * `end`: it stopped being true. `retire`: its writer stopped forming it.
 */
export type TruthOp =
  | { op: 'add'; claim: NewClaim }
  | { op: 'supersede'; target: ClaimId; also?: ClaimId[]; claim: NewClaim }
  | { op: 'answer'; target: ClaimId; claim: NewClaim }
  | { op: 'end'; target: ClaimId }
  | { op: 'retire'; target: ClaimId };

export interface Applied {
  /** The change's seq, for Undo; null when nothing changed. */
  change: number | null;
  /** The claims added, in the order of the operations that added them. */
  added: ClaimId[];
  /** New claims whose words the user's rules or the secret check kept out. */
  refused: number;
}

/** A call that breaks the store's rules: a bad subject, slot, value or target. */
export class TruthError extends Error {}

// The turn lives on globalThis, so a development reload of this module still runs one at a time.
const g = globalThis as unknown as { uuliTruthTurn?: Promise<unknown> };

/** Runs `job` after every truth write queued before it, so two actions never settle at once. */
function inTruthTurn<T>(job: () => Promise<T>): Promise<T> {
  const next = (g.uuliTruthTurn ?? Promise.resolve()).then(job, job);
  g.uuliTruthTurn = next.catch(() => {});
  return next;
}

/** What a live reader's words pass at the door: the user's rules and the secret check. */
const LIVE = { runs: 'live' } as const;

/**
 * Whether the door would keep a new claim's words. Someone else's words are where a sign-in code
 * arrives, so they are checked for one, as a message is.
 */
async function passesDoor(c: NewClaim): Promise<boolean> {
  if (c.wordsBy === 'them' && c.words && looksLikeOneTimeCode(c.words)) return false;
  const d = await judge(LIVE, { text: c.text, ...(c.words ? { words: c.words } : {}) });
  return d.action !== 'drop';
}

function checkClaim(c: NewClaim): void {
  if (!isSubject(c.subject)) throw new TruthError(`Not a subject: ${c.subject}`);
  if (!c.text.trim()) throw new TruthError('A claim needs words');
  const slot = c.slot ?? null;
  if (slot === null) return;
  if (!isSlot(slot)) throw new TruthError(`Not a slot: ${slot}`);
  if (!slotFits(slot, c.subject))
    throw new TruthError(`${slot} does not belong on a ${subjectKind(c.subject)} subject`);
  if (!validSlotValue(slot, c.value)) throw new TruthError(`Not a value for ${slot}`);
}

/** A new claim as the store keeps it: a random id, the base's value it was said over. */
function stored(c: NewClaim, status: ClaimStatus, at: Date, over: JsonValue | null): ClaimInput {
  return {
    id: `c:${randomUUID()}`,
    subject: c.subject,
    about: c.about ?? [],
    slot: c.slot ?? null,
    value: c.slot ? (c.value ?? null) : null,
    text: c.text.trim(),
    words: c.words ?? null,
    wordsBy: c.wordsBy ?? null,
    source: c.source,
    origin: c.origin ?? null,
    force: c.force,
    bound: c.bound,
    status,
    saidAt: c.saidAt ?? at.toISOString(),
    validFrom: c.validFrom ?? null,
    validTo: c.validTo ?? null,
    over,
    question: c.question ?? null,
    confidence: c.confidence ?? null,
    evidence: c.evidence ?? [],
    receipts: c.receipts ?? [],
    handle: c.handle ?? null,
    keys: c.keys ?? null
  };
}

/** Whether `by` may replace `target`: the user's word anything, a Uuli writer only Uuli's. */
const mayReplace = (by: ClaimSource, target: Claim): boolean =>
  by === 'you' || (by.startsWith('uuli.') && target.source.startsWith('uuli.'));

const linkKey = (l: ClaimLink) => `${l.from}>${l.to}>${l.kind}`;

/** Statuses and links as they will be, built up before one write. */
interface Plan {
  add: ClaimInput[];
  statuses: Map<ClaimId, ClaimStatus>;
  addLinks: Map<string, ClaimLink>;
  removeLinks: Map<string, ClaimLink>;
}

/**
 * Settles every slot subject the plan touches against the claims as they will be, and folds the
 * result in: each slot claim's status, and the supersedes and contests links among them. Every
 * claim it reads joins `current`, so each status change knows what it was.
 */
async function settleInto(
  mem: Memory,
  plan: Plan,
  subjects: Set<SubjectId>,
  current: Map<ClaimId, Claim>,
  now: Date
): Promise<void> {
  if (!subjects.size) return;
  // An occurrence settles with its series' claims; a series by itself.
  const rows = await mem.calendarAhead({
    ids: [...subjects].filter((s) => s.startsWith('event:')).map((s) => s.slice('event:'.length))
  });
  const seriesOf = new Map(rows.map((r) => [`event:${r.id}`, r.series]));
  const all = new Set<SubjectId>(subjects);
  for (const s of seriesOf.values()) if (s) all.add(`series:${s}`);
  for (const c of await mem.claims({ subjects: [...all] }))
    if (!current.has(c.id)) current.set(c.id, c);

  // Every claim as the plan leaves it, new ones last in write order.
  const planned = new Map<ClaimId, Claim>();
  for (const c of current.values())
    planned.set(c.id, { ...c, status: plan.statuses.get(c.id) ?? c.status });
  plan.add.forEach((c, i) =>
    planned.set(c.id, {
      ...c,
      status: plan.statuses.get(c.id) ?? c.status,
      seq: Number.MAX_SAFE_INTEGER - plan.add.length + i
    })
  );
  // Links as the plan leaves them. A claim replaced from outside its own slot (a "That's wrong"
  // with no new value, or a claim on another subject) is out of play.
  const stored = await mem.claimLinks({ ids: [...planned.keys()], kinds: ['supersedes'] });
  const supersedes = [
    ...stored.filter((l) => !plan.removeLinks.has(linkKey(l))),
    ...[...plan.addLinks.values()].filter((l) => l.kind === 'supersedes')
  ];
  const fromOutside = new Set<ClaimId>();
  for (const l of supersedes) {
    const from = planned.get(l.from) ?? current.get(l.from);
    const to = planned.get(l.to);
    if (!from || !to || from.status !== 'standing') continue;
    if (from.slot !== to.slot || from.subject !== to.subject) fromOutside.add(l.to);
  }
  const inPlay = (subject: SubjectId) =>
    [...planned.values()].filter(
      (c) =>
        c.subject === subject &&
        c.slot !== null &&
        IN_PLAY.includes(c.status) &&
        !fromOutside.has(c.id)
    );

  const bases = await basesOf(mem, [...all], now);
  for (const subject of subjects) {
    const series = seriesOf.get(subject) ?? null;
    const claims = series ? [...inPlay(subject), ...inPlay(`series:${series}`)] : inPlay(subject);
    const done = settle(bases.get(subject) as Base, claims);
    const own = new Set(claims.filter((c) => c.subject === subject).map((c) => c.id));
    for (const [id, status] of done.statuses) if (own.has(id)) plan.statuses.set(id, status);
    // The links settle derives among this subject's own slot claims, replaced whole.
    const derived = (l: ClaimLink) =>
      own.has(l.from) && own.has(l.to) && planned.get(l.from)?.slot === planned.get(l.to)?.slot;
    const wanted = new Map(done.links.filter(derived).map((l) => [linkKey(l), l]));
    const have = (await mem.claimLinks({ ids: [...own], kinds: ['supersedes', 'contests'] }))
      .filter(derived)
      .filter((l) => !plan.removeLinks.has(linkKey(l)));
    for (const l of have) if (!wanted.has(linkKey(l))) plan.removeLinks.set(linkKey(l), l);
    // An Undo putting back a derived link settle no longer wants leaves it out.
    for (const [k, l] of plan.addLinks)
      if (l.kind !== 'answers' && derived(l) && !wanted.has(k)) plan.addLinks.delete(k);
    for (const [k, l] of wanted) if (!have.some((h) => linkKey(h) === k)) plan.addLinks.set(k, l);
  }
}

/** Writes a plan as one change, with what each status was. Null when it changes nothing. */
async function writePlan(
  mem: Memory,
  action: string,
  plan: Plan,
  current: Map<ClaimId, Claim>,
  at: Date,
  undoes?: number,
  also?: TruthWrite['also']
): Promise<number | null> {
  const fresh = new Set(plan.add.map((c) => c.id));
  for (const c of plan.add) c.status = plan.statuses.get(c.id) ?? c.status;
  const statuses = [...plan.statuses]
    .filter(([id]) => !fresh.has(id))
    .flatMap(([id, status]) => {
      const was = current.get(id)?.status;
      return was && was !== status ? [{ id, status, was }] : [];
    });
  const links = { add: [...plan.addLinks.values()], remove: [...plan.removeLinks.values()] };
  if (!plan.add.length && !statuses.length && !links.add.length && !links.remove.length)
    return null;
  return mem.writeTruth({ action, at, add: plan.add, statuses, links, undoes, also });
}

/** Every claim the operations name, by id. A missing target is a caller's mistake. */
async function targets(mem: Memory, ops: TruthOp[]): Promise<Map<ClaimId, Claim>> {
  const ids = ops.flatMap((o) => [
    ...('target' in o ? [o.target] : []),
    ...(o.op === 'supersede' ? (o.also ?? []) : [])
  ]);
  const found = ids.length ? await mem.claims({ ids }) : [];
  const out = new Map(found.map((c) => [c.id, c]));
  for (const id of ids) if (!out.has(id)) throw new TruthError(`No claim ${id}`);
  return out;
}

/**
 * Applies one action: every operation, then `settle` on each slot subject it touched, written in
 * one transaction with its `truth_changes` row. New words pass the door first; a replacement the
 * user's rules keep out still takes its target down (ended, as nothing replaces it).
 */
export async function apply(
  action: string,
  ops: TruthOp[],
  opts: { now?: Date; also?: TruthWrite['also'] } = {}
): Promise<Applied> {
  for (const o of ops) if ('claim' in o) checkClaim(o.claim);
  return inTruthTurn(async () => {
    const mem = await memory();
    const at = opts.now ?? new Date();
    const current = await targets(mem, ops);
    const plan: Plan = {
      add: [],
      statuses: new Map(),
      addLinks: new Map(),
      removeLinks: new Map()
    };
    const touched = new Set<SubjectId>();
    let refused = 0;
    const slotSubjects = ops.flatMap((o) =>
      'claim' in o && o.claim.slot ? [o.claim.subject] : []
    );
    const bases = await basesOf(mem, slotSubjects, at);

    for (const o of ops) {
      if (o.op === 'end' || o.op === 'retire') {
        plan.statuses.set(o.target, o.op === 'end' ? 'ended' : 'retired');
        const t = current.get(o.target) as Claim;
        if (t.slot) touched.add(t.subject);
        continue;
      }
      const c = o.claim;
      const targets =
        o.op === 'add'
          ? []
          : [o.target, ...(o.op === 'supersede' ? (o.also ?? []) : [])].map(
              (id) => current.get(id) as Claim
            );
      if (!(await passesDoor(c))) {
        refused++;
        if (o.op === 'supersede')
          for (const target of targets)
            if (mayReplace(c.source, target)) {
              plan.statuses.set(target.id, 'ended');
              if (target.slot) touched.add(target.subject);
            }
        continue;
      }
      const over = c.slot ? (bases.get(c.subject)?.slots[c.slot]?.value ?? null) : null;
      const row = stored(c, 'standing', at, over);
      plan.add.push(row);
      if (row.slot) touched.add(row.subject);
      for (const target of targets) {
        if (o.op === 'answer') {
          plan.addLinks.set(linkKey({ from: row.id, to: target.id, kind: 'answers' }), {
            from: row.id,
            to: target.id,
            kind: 'answers'
          });
          continue;
        }
        // A slot claim replacing another on its own slot and subject is settled, not forced.
        if (row.slot && row.slot === target.slot && row.subject === target.subject) continue;
        if (mayReplace(c.source, target)) {
          plan.statuses.set(target.id, 'superseded');
          plan.addLinks.set(linkKey({ from: row.id, to: target.id, kind: 'supersedes' }), {
            from: row.id,
            to: target.id,
            kind: 'supersedes'
          });
          if (target.slot) touched.add(target.subject);
        } else {
          plan.statuses.set(row.id, 'contested');
          plan.addLinks.set(linkKey({ from: row.id, to: target.id, kind: 'contests' }), {
            from: row.id,
            to: target.id,
            kind: 'contests'
          });
        }
      }
    }

    await settleInto(mem, plan, touched, current, at);
    if (opts.also && refused) throw new TruthError('Dependent write refused');
    const change = await writePlan(mem, action, plan, current, at, undefined, opts.also);
    return { change, added: plan.add.map((c) => c.id), refused };
  });
}

/**
 * Takes back one action: the claims it added are undone, every status it changed goes back, and
 * its links are put back as they were; then each slot subject it touched settles again. Written
 * as its own change, which marks the first undone. Null when there is nothing to undo.
 */
export function undo(
  change: number,
  opts: { now?: Date } = {}
): Promise<{ change: number } | null> {
  return inTruthTurn(async () => {
    const mem = await memory();
    const at = opts.now ?? new Date();
    const c = await mem.truthChange(change);
    if (!c || c.undoneAt || c.undoes !== null) return null;
    const current = new Map((await mem.claims({ ids: c.claims })).map((x) => [x.id, x]));
    const plan: Plan = {
      add: [],
      statuses: new Map(),
      addLinks: new Map(),
      removeLinks: new Map()
    };
    for (const id of c.undo.added) if (current.has(id)) plan.statuses.set(id, 'undone');
    for (const s of c.undo.statuses) if (current.has(s.id)) plan.statuses.set(s.id, s.was);
    for (const l of c.undo.links.added) plan.removeLinks.set(linkKey(l), l);
    for (const l of c.undo.links.removed)
      if (current.has(l.from) && current.has(l.to)) plan.addLinks.set(linkKey(l), l);
    // An undone claim holds no links, even ones a later action made to it.
    for (const l of await mem.claimLinks({ ids: c.undo.added }))
      plan.removeLinks.set(linkKey(l), l);
    const touched = new Set(
      [...current.values()].filter((x) => x.slot !== null).map((x) => x.subject)
    );
    await settleInto(mem, plan, touched, current, at);
    const written = await writePlan(mem, 'undo', plan, current, at, change);
    if (written !== null) return { change: written };
    // Nothing left to change still marks the action undone, so it is not offered again.
    const none = { add: [], statuses: [], links: { add: [], remove: [] } };
    return { change: await mem.writeTruth({ action: 'undo', at, ...none, undoes: change }) };
  });
}
