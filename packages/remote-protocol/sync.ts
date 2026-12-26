import { digest, json } from './crypto.ts';
import type { RowDelta } from './api.ts';

export function revision(rows: object[]) {
  return digest(json(rows));
}

// The desktop remembers only fingerprints of the last visible, bounded response.
export function fingerprints(rows: object[]) {
  return { revision: revision(rows), keys: rows.map((row) => digest(json(row))) };
}

type Fingerprints = ReturnType<typeof fingerprints>;

export function changes<T extends object>(
  previous: Fingerprints,
  next: Fingerprints,
  rows: T[]
): RowDelta<T> {
  const base = previous.revision;
  if (base === next.revision) return { base };
  const indexes = new Map<string, number[]>();
  previous.keys.forEach((key, index) => {
    const options = indexes.get(key) ?? [];
    options.push(index);
    indexes.set(key, options);
  });
  return {
    base,
    revision: next.revision,
    rows: rows.map((row, i) => indexes.get(next.keys[i])?.pop() ?? row)
  };
}

// A missed push, an optimistic edit or an out-of-order reply needs a fresh snapshot.
export function restore<T extends object>(previous: T[], delta: RowDelta<T>): T[] | undefined {
  if (revision(previous) !== delta.base) return;
  if (!delta.rows) return delta.revision === undefined ? previous : undefined;
  const used = new Set<number>();
  const next: T[] = [];
  for (const row of delta.rows) {
    if (typeof row === 'number') {
      if (!Number.isInteger(row) || row < 0 || row >= previous.length || used.has(row)) return;
      used.add(row);
      next.push(previous[row]);
    } else next.push(row);
  }
  return revision(next) === delta.revision ? next : undefined;
}
