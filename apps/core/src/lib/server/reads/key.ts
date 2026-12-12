// The signature of what an item's read was made from (`keepers.about_key`): a read whose item has
// changed since is stale. Apart from the reader, so the list can tell a stale read without it.
import { createHash } from 'node:crypto';
import type { Keeper } from '../watch/keepers.ts';

/** The signature of an item's kind, words, person and due, as its read was made from them. */
export function aboutKey(
  k: Pick<Keeper, 'title' | 'detail' | 'due' | 'due_day' | 'who' | 'kind'>
): string {
  // A day goes where a time would, so keys stay stable for items with a time.
  const due = k.due ? new Date(k.due).toISOString() : (k.due_day ?? '');
  return createHash('sha1')
    .update([k.kind, k.title, k.detail ?? '', k.who ?? '', due].join('\u0000'))
    .digest('hex')
    .slice(0, 16);
}
