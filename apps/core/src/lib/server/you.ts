// The user's own words and actions: one way into the log for them. What the user types passes
// the same door as anything a source reads, so a never-store rule or a pasted key keeps it out.
import { randomUUID } from 'node:crypto';
import type { EventId, JsonValue, Withheld } from '@uuli/contract';
import { admit } from './core/door.ts';

/** The `you` source: what the user types takes the day's store rules. */
export const YOU = { id: 'you', runs: 'live' } as const;

/**
 * Logs one of the user's own actions through the door. `id` is null when it was kept out, with
 * `withheld` naming the category. `body` must hold every string the caller goes on to keep.
 */
export async function logYou(
  kind: string,
  body: { [key: string]: JsonValue }
): Promise<{ id: EventId | null; at: string; withheld: Withheld[] }> {
  const now = new Date().toISOString();
  const id: EventId = `you:${kind}:${randomUUID()}`;
  const { withheld } = await admit(YOU, [
    { id, at: now, seen: now, source: YOU.id, kind, handles: [], body }
  ]);
  return { id: withheld.length === 0 ? id : null, at: now, withheld };
}
