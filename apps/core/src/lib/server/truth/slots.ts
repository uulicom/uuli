// What a slot may hold and which subjects carry it. Code checks every value against its slot
// before a claim is stored, so a reader never meets a value it cannot read.
import {
  isDay,
  SLOT_SUBJECTS,
  SLOTS,
  type ClaimRef,
  type JsonValue,
  RELATION_GROUPS,
  RELATION_KINDS,
  type PersonRole,
  type RelationFrom,
  type RelationGroup,
  type RelationKind,
  type Slot,
  type SubjectId
} from '@uuli/contract';

/** The kind of a subject id: `event` for `event:12@...`, `e` for a thing, `self`. */
export function subjectKind(subject: string): string {
  const at = subject.indexOf(':');
  return at === -1 ? subject : subject.slice(0, at);
}

const SUBJECT_KINDS = new Set([
  'self',
  'e',
  'item',
  'event',
  'series',
  'routine',
  'activity',
  'topic'
]);

/** Whether `s` is a subject id Uuli knows: a known kind with a non-empty id after it. */
export function isSubject(s: unknown): s is SubjectId {
  if (typeof s !== 'string') return false;
  if (s === 'self') return true;
  const kind = subjectKind(s);
  return kind !== s && kind !== 'self' && SUBJECT_KINDS.has(kind) && s.length > kind.length + 1;
}

export const isSlot = (s: unknown): s is Slot => SLOTS.includes(s as Slot);

/** Whether the slot belongs on this subject (`SLOT_SUBJECTS`). */
export const slotFits = (slot: Slot, subject: string): boolean =>
  SLOT_SUBJECTS[slot].includes(subjectKind(subject));

type Obj = { [key: string]: JsonValue };
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isInstant = (v: unknown): v is string => typeof v === 'string' && !isNaN(Date.parse(v));
const isText = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
/** Only the keys named, so a value never carries more than its slot says. */
const only = (v: Obj, keys: string[]) => Object.keys(v).every((k) => keys.includes(k));

/** Whether `value` is what `slot` holds (`SlotValues` in the contract). */
export function validSlotValue(slot: Slot, value: unknown): boolean {
  if (!isObj(value)) return false;
  const v = value;
  switch (slot) {
    case 'event.start':
      return 'day' in v
        ? only(v, ['day']) && isDay(v.day)
        : only(v, ['at', 'end']) && isInstant(v.at) && (v.end === undefined || isInstant(v.end));
    case 'event.place':
      return only(v, ['place']) && isText(v.place);
    case 'event.on':
      return only(v, ['on']) && typeof v.on === 'boolean';
    case 'event.attending':
      return only(v, ['going']) && typeof v.going === 'boolean';
    case 'item.status':
      return (
        only(v, ['status']) &&
        typeof v.status === 'string' &&
        ['open', 'done', 'dismissed', 'past'].includes(v.status)
      );
    case 'item.due': {
      if (!only(v, ['due'])) return false;
      const d = v.due;
      if (d === null) return true;
      if (!isObj(d)) return false;
      return 'day' in d ? only(d, ['day']) && isDay(d.day) : only(d, ['at']) && isInstant(d.at);
    }
    case 'item.owner':
      return (
        only(v, ['owner']) &&
        typeof v.owner === 'string' &&
        (v.owner === 'you' || v.owner === 'them' || /^e:.+/.test(v.owner))
      );
    case 'item.summary':
      return only(v, ['summary']) && isText(v.summary);
    case 'person.relation':
      return (
        only(v, ['relation', 'group', 'kind']) &&
        isText(v.relation) &&
        (v.group === undefined || RELATION_GROUPS.includes(v.group as RelationGroup)) &&
        (v.kind === undefined || RELATION_KINDS.includes(v.kind as RelationKind))
      );
    case 'person.name':
      return only(v, ['name']) && isText(v.name);
    case 'routine.when': {
      const keys = ['weekdays', 'time', 'minutes', 'everyWeeks', 'from', 'until', 'title'];
      const days = v.weekdays;
      return (
        only(v, keys) &&
        Array.isArray(days) &&
        days.length > 0 &&
        days.every((d) => Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6) &&
        (v.time === undefined || (typeof v.time === 'string' && CLOCK.test(v.time))) &&
        (v.minutes === undefined || (Number.isInteger(v.minutes) && (v.minutes as number) > 0)) &&
        (v.everyWeeks === undefined ||
          (Number.isInteger(v.everyWeeks) && (v.everyWeeks as number) >= 1)) &&
        (v.from === undefined || isDay(v.from)) &&
        (v.until === undefined || isDay(v.until)) &&
        (v.title === undefined || isText(v.title))
      );
    }
    case 'activity.state':
      return (
        only(v, ['active', 'since', 'until']) &&
        typeof v.active === 'boolean' &&
        (v.since === undefined || isDay(v.since)) &&
        (v.until === undefined || isDay(v.until))
      );
  }
}

/** A ref as its parts: `claim:c:1` is `{ kind: 'claim', id: 'c:1' }`. Null when it is not one. */
export function readRef(ref: string): { kind: string; id: string } | null {
  const at = ref.indexOf(':');
  if (at <= 0 || at === ref.length - 1) return null;
  const kind = ref.slice(0, at);
  const id = ref.slice(at + 1);
  if (kind === 'claim') return id.startsWith('c:') ? { kind, id } : null;
  if (kind === 'part') return /#\d+$/.test(id) ? { kind, id } : null;
  if (kind === 'clash') return id.includes('+') ? { kind, id } : null;
  return ['item', 'event', 'series'].includes(kind) ? { kind, id } : null;
}

/** Whether `ref` is a `ClaimRef`. */
export const isRef = (ref: unknown): ref is ClaimRef =>
  typeof ref === 'string' && readRef(ref) !== null;

// ---------------------------------------------------------------------------------------------
// Who someone is (P4): one relation slot, written by every source, read by every screen.

/**
 * One telling of who someone is, from any source. `who`: a person's thing id (`e:...`), or a name
 * the Mac ties to a person through the one matcher. `words`: the user's own words, for `told`; the
 * words a reveal reading cites, for `reveal`. `group`: family, work, clients, friends or none; the
 * slot's value holds it (`validSlotValue`), and `relation.ts` keeps it and gives it back in `roleOf`.
 */
export interface SetRelationArgs {
  who: string;
  relation: string;
  from: RelationFrom;
  words?: string;
  /** The group they are in, when the telling said it (round 2, Shape B). */
  group?: RelationGroup;
  /** The People page's kind the AI read it as, when one fits (round 2, 5D). */
  kind?: RelationKind;
}

/**
 * Writes the person's `person.relation` slot, one action with Undo (`truth/relation.ts`). The same
 * word again from the same source changes nothing.
 */
export async function setRelation(args: SetRelationArgs): Promise<void> {
  await (await import('./relation.ts')).setRelation(args);
}

/**
 * The role every reader names a person by (`truth/relation.ts`): the newest of what the user told
 * Uuli and of the People page, `unsure` when those two disagree, else the reveal's reading.
 */
export async function roleOf(subject: `e:${string}`): Promise<PersonRole> {
  return (await import('./relation.ts')).roleOf(subject);
}
