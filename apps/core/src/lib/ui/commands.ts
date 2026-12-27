import type { IconName } from './Icon.svelte';

export interface Command {
  id: string;
  icon: IconName;
  label: string;
  hint?: string;
  keys?: string;
  words?: string;
  run: () => unknown;
}

// Exact matches outrank prefixes. Skip letters only inside the same field.
export function matchScore(value: string, query: string) {
  const label = value.toLowerCase();
  const q = query.trim().toLowerCase();
  if (!q || label === q) return 0;
  const start = label.indexOf(q);
  if (start === 0) return 1;
  if (start > 0) return 2;
  if (q.length < 2 || q.length > 64) return Infinity;
  let at = 0,
    gaps = 0;
  for (const c of q) {
    const hit = label.indexOf(c, at);
    if (hit < 0) return Infinity;
    gaps += hit - at;
    at = hit + 1;
  }
  return 3 + gaps;
}
export function ranked<T extends { label: string; words?: string }>(list: T[], query: string) {
  if (!query.trim()) return list;
  return list
    .map((item) => ({
      item,
      score: Math.min(
        matchScore(item.label, query),
        item.words ? matchScore(item.words, query) + 1 : Infinity
      )
    }))
    .filter(({ score }) => Number.isFinite(score))
    .sort((a, b) => a.score - b.score)
    .map(({ item }) => item);
}

export function backToSearch(e: KeyboardEvent, value: string) {
  return (
    !value &&
    e.key === 'Backspace' &&
    !e.repeat &&
    !e.isComposing &&
    !e.altKey &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.shiftKey
  );
}
