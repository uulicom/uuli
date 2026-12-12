// @joshxpierce's settling rule as one pure function (docs/decisions/2026-12-07_one-truth-layer.md). A claim
// settles a slot only when it is about the same item (bound by a press or a sure check), comes from
// someone entitled to decide that slot (`ENTITLED`), and settles rather than guesses or asks.
// Anything else leaves the slot open, and every surface shows both sides and asks.
import type {
  Claim,
  ClaimId,
  ClaimLink,
  ClaimSource,
  ClaimStatus,
  JsonValue,
  Slot,
  SubjectId
} from '@uuli/contract';

/** Who may stand behind a value: the user, someone else (unknown), a person, or the calendar. */
export type Party = 'you' | 'them' | 'calendar' | `person:${string}`;

/**
 * A part someone plays for a subject. `organiser`: who set up an event (its calendar is their
 * record). `asker`: who asked for an item. `agreed`: each side of a plan made between two.
 * `subject`: a person, about their own name. `messaged`: a person whose message (origin
 * 'messages') moves or calls off an entry the user made themselves.
 */
export type Role = 'you' | 'organiser' | 'asker' | 'agreed' | 'subject' | 'messaged';

/**
 * Who may settle each slot. The user decides for themselves and their word beats a record, so
 * `you` is in every row; the rest say whose word settles without asking.
 */
export const ENTITLED: Readonly<Record<Slot, readonly Role[]>> = {
  // The organiser sets the time, place and whether it is on. An entry the user made themselves is
  // their copy of what someone told them, so a later message from a person they know that moves or
  // calls it off is newer than the entry (`messaged`, docs/decisions/2026-12-08_facts-hold-between-answers.md).
  'event.start': ['you', 'organiser', 'messaged'],
  'event.place': ['you', 'organiser'],
  'event.on': ['you', 'organiser', 'messaged'],
  // Only the user decides whether they go.
  'event.attending': ['you'],
  // The asker may withdraw or close their own ask.
  'item.status': ['you', 'asker'],
  // The asker sets their deadline; on a plan, either side's latest word stands.
  'item.due': ['you', 'asker', 'agreed'],
  // On a plan, either side may take it on.
  'item.owner': ['you', 'agreed'],
  'item.summary': ['you'],
  'person.relation': ['you'],
  // A person may say what they are called.
  'person.name': ['you', 'subject'],
  'routine.when': ['you'],
  'activity.state': ['you']
};

/** A slot's value on the base record: what the calendar or the list row says. */
export interface BaseSlot {
  value: JsonValue;
  by: 'calendar' | 'record';
}

/** The subject as its own record has it, and who plays each part for it. */
export interface Base {
  subject: SubjectId;
  slots: Partial<Record<Slot, BaseSlot>>;
  parties: { organiser?: Party; asker?: Party; agreed?: readonly Party[] };
}

/** One value a slot has on record, and who gave it. */
export interface Side {
  value: JsonValue | null;
  source: ClaimSource | 'record';
  /** The claim, when a claim gave it; none for the base record. */
  claim?: ClaimId;
  at?: string;
}

/** A slot as it stands now. */
export interface SlotNow {
  slot: Slot;
  /** The value that holds; null when nothing has settled it. */
  value: JsonValue | null;
  /** What holds it; null when nothing does. */
  by: Side | null;
  /** Other values still on record that did not win, shown beside it ("Your calendar says 10:00"). */
  also: Side[];
  /** Open: an answer is needed. `sides` then holds every value, the standing one first. */
  contested: boolean;
  sides: Side[];
}

export interface Settled {
  slots: Partial<Record<Slot, SlotNow>>;
  /** The status each slot claim on this subject should have now. */
  statuses: Map<ClaimId, ClaimStatus>;
  /** The supersedes and contests links among those claims, as they should be now. */
  links: ClaimLink[];
}

/** Statuses a slot claim can be settled from; the others are out of play. */
export const IN_PLAY: readonly ClaimStatus[] = ['standing', 'superseded', 'contested'];

/** A value with its words folded and its instants read, so two ways of writing one value match. */
function norm(v: JsonValue | null | undefined): JsonValue | null {
  if (v === undefined || v === null) return null;
  if (typeof v === 'string') {
    if (/^\d{4}-\d{2}-\d{2}T/.test(v) && !isNaN(Date.parse(v))) return Date.parse(v);
    return v.trim().replace(/\s+/g, ' ').toLowerCase();
  }
  if (Array.isArray(v)) return v.map(norm);
  if (typeof v === 'object') {
    const out: { [key: string]: JsonValue } = {};
    for (const k of Object.keys(v).sort()) if (v[k] !== undefined) out[k] = norm(v[k]);
    return out;
  }
  return v;
}

/** Whether two slot values say the same thing. */
export const sameValue = (a: JsonValue | null | undefined, b: JsonValue | null | undefined) =>
  JSON.stringify(norm(a)) === JSON.stringify(norm(b));

/** Whether `source` plays `role` for this subject. An unknown other ('them') plays none. */
function plays(role: Role, source: ClaimSource, base: Base, origin?: Claim['origin']): boolean {
  const { organiser, asker, agreed } = base.parties;
  switch (role) {
    case 'you':
      return source === 'you';
    case 'organiser':
      // The calendar is the organiser's own record.
      return source === 'calendar' || (organiser !== undefined && source === organiser);
    case 'asker':
      return asker !== undefined && source === asker;
    case 'agreed':
      return !!agreed?.includes(source as Party);
    case 'subject':
      return base.subject.startsWith('e:') && source === `person:${base.subject}`;
    case 'messaged':
      // Only a message itself, and only on the user's own entry: an invitation is its organiser's
      // record, and a person's word from anywhere else leaves the slot open.
      return organiser === 'you' && origin === 'messages' && source.startsWith('person:');
  }
}

/** Whether `c` is entitled to settle its slot on this subject. */
export function entitled(
  c: Pick<Claim, 'slot' | 'source'> & { origin?: Claim['origin'] },
  base: Base
): boolean {
  return c.slot !== null && ENTITLED[c.slot].some((r) => plays(r, c.source, base, c.origin));
}

const sideOf = (c: Claim): Side => ({
  value: c.value,
  source: c.source,
  claim: c.id,
  at: c.saidAt
});

const order = (a: Claim, b: Claim) => a.saidAt.localeCompare(b.saidAt) || a.seq - b.seq;

/** One slot, from its base value and its claims in the order they were said. */
function settleSlot(
  slot: Slot,
  base: Base,
  claims: Claim[],
  out: { statuses: Map<ClaimId, ClaimStatus>; links: ClaimLink[] }
): SlotNow {
  const record = base.slots[slot];
  const baseSide: Side | null = record ? { value: record.value, source: record.by } : null;
  let holder: Side | null = baseSide;
  let holderClaim: Claim | null = null;
  // The user's value a later entitled word replaced: carried beside the new value, never lost.
  let carried: Side | null = null;
  let open: Claim[] = [];

  for (const c of claims) {
    if (holder && sameValue(c.value, holder.value)) {
      // It agrees with what holds: it stands beside it. The user's agreeing word guards it, and
      // their later settling word takes the place of their earlier one, so a press on "Which is
      // right?" that picks the side already held answers the question.
      out.statuses.set(c.id, 'standing');
      const answers =
        holderClaim?.source === 'you' && c.force === 'settles' && c.bound !== 'unsure';
      if (c.source === 'you' && (!holderClaim || answers)) {
        holderClaim = c;
        holder = sideOf(c);
      }
      // The user picking the value that holds answers the open question: the other sides go.
      if (c.source === 'you' && c.force === 'settles' && c.bound !== 'unsure') {
        for (const was of open) {
          out.statuses.set(was.id, 'superseded');
          out.links.push({ from: c.id, to: was.id, kind: 'supersedes' });
        }
        open = [];
      }
      continue;
    }
    const sameItem = c.bound === 'exact' || c.bound === 'sure';
    if (sameItem && entitled(c, base) && c.force === 'settles') {
      // A settling act from someone entitled to this slot stands, even over the user's word: the
      // asker withdrawing their own ask, the organiser moving their own plan.
      if (holderClaim?.source === 'you' && c.source !== 'you') carried = sideOf(holderClaim);
      else if (c.source === 'you') carried = null;
      for (const was of [holderClaim, ...open]) {
        if (!was) continue;
        out.statuses.set(was.id, 'superseded');
        out.links.push({ from: c.id, to: was.id, kind: 'supersedes' });
      }
      open = [];
      holderClaim = c;
      holder = sideOf(c);
      out.statuses.set(c.id, 'standing');
    } else {
      // Someone not entitled, or a word that does not settle: the slot is open, both sides shown.
      out.statuses.set(c.id, 'contested');
      open.push(c);
      if (holderClaim) out.links.push({ from: c.id, to: holderClaim.id, kind: 'contests' });
    }
  }

  const also: Side[] = carried ? [carried] : [];
  const sides: Side[] = [];
  // The base record beside a claim that holds. Unmoved since the claim was said, it is carried
  // along. Moved since: the calendar is the organiser's own record, so it moves the slot and the
  // claim's value is carried; a list row may have been moved by anyone, so it reopens the slot.
  let reopened = false;
  if (holderClaim && baseSide && !sameValue(baseSide.value, holderClaim.value)) {
    const said = holderClaim.over;
    const moved = said !== null && !sameValue(baseSide.value, said);
    if (!moved) also.push(baseSide);
    else if (baseSide.source === 'calendar') {
      also.unshift(sideOf(holderClaim));
      holder = baseSide;
    } else reopened = true;
  }
  const contested = open.length > 0 || reopened;
  if (contested) {
    if (holder) sides.push(holder);
    if (reopened && baseSide) sides.push(baseSide);
    sides.push(...open.map(sideOf));
  }
  return { slot, value: holder?.value ?? null, by: holder, also, contested, sides };
}

/**
 * Every slot of one subject as it stands: the base record's values, then its claims in the order
 * they were said, each settling or opening its slot. Claims out of play and prose are passed over.
 * Pure: the same base and claims always give the same answer.
 */
export function settle(base: Base, claims: readonly Claim[]): Settled {
  const out = { statuses: new Map<ClaimId, ClaimStatus>(), links: [] as ClaimLink[] };
  const inPlay = claims
    .filter((c) => c.slot !== null && IN_PLAY.includes(c.status))
    .slice()
    .sort(order);
  const slots: Partial<Record<Slot, SlotNow>> = {};
  const named = new Set<Slot>([
    ...(Object.keys(base.slots) as Slot[]),
    ...inPlay.map((c) => c.slot as Slot)
  ]);
  for (const slot of named)
    slots[slot] = settleSlot(
      slot,
      base,
      inPlay.filter((c) => c.slot === slot),
      out
    );
  return { slots, statuses: out.statuses, links: out.links };
}
