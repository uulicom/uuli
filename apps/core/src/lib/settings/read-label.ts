import { dueWords } from '@uuli/contract';
import type { ReadSource } from '#lib/api.ts';

const things = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'thing' : 'things'}`;

/**
 * When a read was, inside a sentence, in the contract's date words counted in calendar days: "today,
 * 11 PM" at 00:30 the next day, "Tue, 9 AM", "21 Nov, 7 AM".
 */
export const readWhen = (last: string, now: Date) =>
  dueWords({ at: last }, now).replace(/^(Today|Tomorrow|Yesterday)/, (w) => w.toLowerCase());

/**
 * What a row of "What Uuli has read" holds: "1,204 things, last read today, 9:14 AM", or "Nothing
 * read" only when nothing is held. The count is what is held (`events`, `moments`, `writing`), not
 * what the last read found. With no read noted it says only how many; a time that is not a read is
 * never shown as one.
 */
export function heldLabel(
  r: Pick<ReadSource, 'count' | 'last' | 'events' | 'moments' | 'writing'>,
  now = new Date()
): string {
  const held = r.events + r.moments + r.writing;
  if (r.count > 0)
    return r.last ? `${things(r.count)}, last read ${readWhen(r.last, now)}` : things(r.count);
  if (held === 0) return 'Nothing read';
  return r.last
    ? `${things(held)}. Last read ${readWhen(r.last, now)}, found nothing new.`
    : things(held);
}
