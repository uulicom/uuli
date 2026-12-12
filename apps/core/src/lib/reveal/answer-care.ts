/** Words compared as letters and digits only, so case and punctuation never make a second care. */
const bare = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** The buttons of a yes-or-no question: they say nothing to keep. */
const BUTTONS = new Set(['yes', 'not quite']);

/**
 * What of an answer to the reveal's question becomes something the person cares about, or null.
 * Words they typed are kept on any reveal. A pick from the question's own choices is kept only on
 * the first, where the question asks for a focus. Words that are already a care are not kept again.
 */
export function answerCare(
  text: string,
  {
    choices = [],
    first,
    have = []
  }: {
    /** The question's own choices. */
    choices?: readonly string[];
    /** Whether a choice is a focus to keep: a run's first reveal whose question has choices. */
    first: boolean;
    /** What their cares already say: statements and their own words. */
    have?: readonly string[];
  }
): string | null {
  const words = text.replace(/\s+/g, ' ').trim();
  const key = bare(words);
  if (!key || BUTTONS.has(key)) return null;
  const picked = choices.some((c) => bare(c) === key);
  if (picked && !first) return null;
  return have.some((h) => bare(h) === key) ? null : words;
}
