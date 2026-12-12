// The one way a picture line's text is written, so a guess never passes as something the user
// said. `linesFor` skips the mark for the user's own quote on Uuli's own prompts.
import type { Standing } from './types.ts';

/** What follows a line that is only Uuli's guess. */
export const GUESS_MARK = "(Uuli's guess)";

/** The line's text, marked as Uuli's guess when it stands sure or heard. */
export function markGuess(line: { text: string; standing: Standing }): string {
  return line.standing === 'sure' || line.standing === 'heard'
    ? `${line.text} ${GUESS_MARK}`
    : line.text;
}
