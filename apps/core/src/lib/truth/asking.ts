// What "Did you mean" says, on the user's screen and in what the core keeps
// (docs/decisions/2026-12-08_a-picker-says-what-it-is-for.md). The question says what a pick does,
// and a line after the pick says what it did. Plain TypeScript, shared by the page and the core.

/** What a ref names, by its prefix: one of Uuli's lines, a calendar event, a list item or a person. */
export type PickKind = 'claim' | 'event' | 'item' | 'person';

export function kindOfRef(ref: string): PickKind {
  if (ref.startsWith('claim:')) return 'claim';
  if (ref.startsWith('event:') || ref.startsWith('series:')) return 'event';
  if (ref.startsWith('item:')) return 'item';
  return 'person';
}

/**
 * The question over a picker and what picking does, from what the options are. A line of Uuli's
 * is replaced by the user's words; an event, an item or a person keeps their words with it.
 */
export function askingQuestion(refs: readonly string[]): { question: string; does: string } {
  const kinds = new Set(refs.map(kindOfRef));
  if (kinds.size === 1 && kinds.has('claim'))
    return {
      question: 'Which of these does what you said correct?',
      does: 'Your words replace the one you pick.'
    };
  return {
    question: 'Which of these is what you said about?',
    does: 'Uuli keeps your words with the one you pick.'
  };
}

/** The most of an option's words a picker and its confirmation show. */
export const LABEL_SHOWN = 60;

/** An option's words, cut to fit a chip. */
export const shortLabel = (label: string): string =>
  label.length > LABEL_SHOWN ? `${label.slice(0, LABEL_SHOWN - 1)}…` : label;

/** The line a pick leaves under the note: what it did. `null` is "Neither". */
export function pickedLine(pick: { ref: string; label: string } | null): string {
  if (!pick) return 'Kept as you said it.';
  const what = `"${shortLabel(pick.label)}"`;
  return kindOfRef(pick.ref) === 'claim'
    ? `Replaced ${what} with your words.`
    : `Kept your words with ${what}.`;
}
