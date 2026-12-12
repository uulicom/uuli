// A claim split into its sentences, the same way on the screen and in the core, so "Which part is
// wrong?" ticks name the same sentences on both sides (docs/decisions/2026-12-07_one-truth-layer.md).

/** The sentences of a claim, in order: a stop, a question or an exclamation and a space end one. */
export function sentencesOf(text: string): string[] {
  return text
    .replace(/\s+/g, ' ')
    .trim()
    .split(/(?<=[.!?…])\s+(?=\S)/)
    .map((s) => s.trim())
    .filter(Boolean);
}
