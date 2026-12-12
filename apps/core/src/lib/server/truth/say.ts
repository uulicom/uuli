// How a settled slot is said in a prompt or an answer (docs/decisions/2026-12-07_one-truth-layer.md):
// the value that holds, what else is still on record beside it ("you told Uuli 10:20 AM; the
// calendar still says 10 AM"), and an open slot with both sides and a question. Pure: the readers
// in `now.ts` give the slots, this gives the words. Never a person's name: a side from someone
// else is "they".
import {
  clock,
  dateWords,
  dayOf,
  dueDay,
  WEEKDAYS,
  weekdayOf,
  type Due,
  type JsonValue,
  type Slot,
  type SlotValues
} from '@uuli/contract';
import type { Side, SlotNow } from './settle.ts';

/** A due as a prompt says it: the weekday, then the date, and the time when it has one. */
export const sayDue = (due: Due, now: Date): string =>
  `${WEEKDAYS[weekdayOf(dueDay(due))].slice(0, 3)} ${dateWords(due, now)}`;

/** Who gave a side, as a prompt says it. `record` is the calendar for an event, else the list. */
export function sayWho(side: Pick<Side, 'source'>, slot: Slot): string {
  const s = side.source;
  if (s === 'you') return 'you told Uuli';
  if (s === 'calendar') return 'the calendar says';
  if (s === 'record') return slot.startsWith('event.') ? 'the calendar says' : 'your list says';
  if (s.startsWith('person:')) return 'they said';
  return 'Uuli read';
}

/** A slot's value in plain words, or null when it has none worth saying. */
export function sayValue(
  slot: Slot,
  value: JsonValue | null,
  now: Date,
  /** Another value of the same slot: a start on the same day says only its time. */
  beside?: JsonValue | null
): string | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  switch (slot) {
    case 'event.start': {
      const s = v as SlotValues['event.start'];
      if ('day' in s) return sayDue({ day: s.day }, now);
      const other = beside as SlotValues['event.start'] | null | undefined;
      const sameDay = other && 'at' in other && dayOf(new Date(other.at)) === dayOf(new Date(s.at));
      return sameDay ? clock(new Date(s.at)) : sayDue({ at: s.at }, now);
    }
    case 'event.place':
      return String(v.place ?? '') || null;
    case 'event.on':
      return v.on === false ? 'cancelled' : 'on';
    case 'event.attending':
      return v.going === false ? 'not going' : 'going';
    case 'item.status':
      return v.status === 'open' ? 'still open' : String(v.status);
    case 'item.due':
      return v.due ? sayDue(v.due as Due, now) : 'no date';
    case 'item.owner':
      return v.owner === 'you'
        ? 'you do it'
        : v.owner === 'them'
          ? 'they do it'
          : 'someone else does it';
    case 'item.summary':
      return String(v.summary ?? '') || null;
    case 'person.relation':
      return String(v.relation ?? '') || null;
    case 'person.name':
      return String(v.name ?? '') || null;
    case 'activity.state':
      return v.active === false ? 'stopped' : 'still going';
    case 'routine.when':
      return null;
  }
}

/**
 * What a slot adds to a line: for an open slot, every side and a question ("open: you told Uuli
 * 10:20 AM; the calendar says 10 AM. Ask which stands."); for a settled one, what else is still on
 * record ("you told Uuli 10:20 AM; the calendar still says 10 AM"). Empty when it adds nothing.
 */
export function slotNote(s: SlotNow, now: Date): string {
  if (s.contested) {
    const sides = s.sides.flatMap((side) => {
      const said = sayValue(s.slot, side.value, now, s.sides[0]?.value);
      return said ? [`${sayWhoWhen(side, s.slot, now)} ${said}`] : [];
    });
    // Both sides with their dates, so a question shows what each source said and when.
    return sides.length >= 2
      ? `open: ${sides.join('; ')}. Ask which stands, naming each source and its date`
      : '';
  }
  if (!s.also.length || !s.by) return '';
  const held = sayValue(s.slot, s.value, now, s.also[0]?.value);
  const also = s.also.flatMap((side) => {
    const said = sayValue(s.slot, side.value, now, s.value);
    return said ? [`${sayWho(side, s.slot).replace(/ says$/, ' still says')} ${said}`] : [];
  });
  return held && also.length ? `${sayWhoWhen(s.by, s.slot, now)} ${held}; ${also.join('; ')}` : '';
}

/**
 * `sayWho` with the day a message said it, for a side someone else gave ("a message on Mon 7 Dec
 * said"): the newer word is the one that holds, and the answer names it with its date.
 */
function sayWhoWhen(side: Pick<Side, 'source' | 'at'>, slot: Slot, now: Date): string {
  if (!side.source.startsWith('person:') || !side.at || Number.isNaN(Date.parse(side.at)))
    return sayWho(side, slot);
  return `a message on ${sayDue({ day: dayOf(new Date(side.at)) }, now)} said`;
}

/** Every slot's note, in the order given, as one parenthesis; empty when none adds anything. */
export function slotNotes(slots: Partial<Record<Slot, SlotNow>>, now: Date): string {
  const notes = (Object.values(slots) as SlotNow[]).map((s) => slotNote(s, now)).filter(Boolean);
  return notes.length ? ` (${notes.join('. ')})` : '';
}
