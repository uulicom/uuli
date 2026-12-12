// What Uuli worked out that rests only on asks and promises not done yet
// (docs/decisions/2026-12-09_a-line-on-your-list-says-where-it-stands.md). The reveal's check marks
// such a line `open` (`checkClaims`); Memory lists it under "Still open", never among what Uuli
// worked out as settled, and never drops it.

/** What the "Still open" part of Memory is called, and what it says under its name. */
export const STILL_OPEN = {
  title: 'Still open',
  about: 'From asks and promises not done yet. Uuli says each as open, with its day, until it is.'
} as const;

/** The lines that rest only on open items, and the rest, each in the order given. */
export function stillOpen<T extends { open?: true }>(
  things: readonly T[]
): { open: T[]; settled: T[] } {
  return {
    open: things.filter((t) => t.open === true),
    settled: things.filter((t) => t.open !== true)
  };
}
