// Stable ids and change fingerprints for scanned items, so a later scan can
// tell what is new, what changed and what went away.
import { createHash } from 'node:crypto';
import type { RawItem } from '@uuli/contract';

function sha1(text: string): string {
  return createHash('sha1').update(text).digest('hex');
}

/** Stable across scans: source, kind and key, hashed to 16 hex characters. */
export function itemId(item: Pick<RawItem, 'source' | 'kind' | 'key'>): string {
  return sha1(`${item.source}|${item.kind}|${item.key}`).slice(0, 16);
}

/**
 * Changes when the item's label, text, weight, date or facts change, so a renamed event, page
 * title or repo is stored and embedded again: memory embeds the label and text. An item with a
 * body also changes when the body does, so an edited document is embedded again.
 */
export function fingerprint(item: RawItem): string {
  const facts = Object.entries(item.facts ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const parts: unknown[] = [
    item.source,
    item.kind,
    item.key,
    item.label,
    item.text,
    item.weight,
    item.at ?? null,
    facts
  ];
  if (item.body !== undefined) parts.push(sha1(item.body));
  return sha1(JSON.stringify(parts));
}

export interface ItemDiff {
  added: string[];
  changed: string[];
  unchanged: string[];
  removed: string[];
}

/** Compares this scan against the previous one's id to fingerprint map. */
export function diff(previous: Map<string, string>, items: RawItem[]): ItemDiff {
  const out: ItemDiff = { added: [], changed: [], unchanged: [], removed: [] };
  const seen = new Set<string>();
  for (const item of items) {
    const id = itemId(item);
    if (seen.has(id)) continue;
    seen.add(id);
    const before = previous.get(id);
    if (before === undefined) out.added.push(id);
    else if (before === fingerprint(item)) out.unchanged.push(id);
    else out.changed.push(id);
  }
  for (const id of previous.keys()) if (!seen.has(id)) out.removed.push(id);
  return out;
}
