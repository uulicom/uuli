// A mail as the list reads it: one line, its subject and then its first 600 characters as written.
// No sentence is picked by its words: the user's AI, or the reader on this Mac, reads it whole.
// docs/decisions/2026-12-07_uuli-reads-mail-with-a-yes.md,
// docs/decisions/2026-12-09_the-list-reads-no-words-without-your-ai.md
import type { Msg } from '@uuli/funnel';

/** The longest line a mail becomes, in characters. */
const LINE_MAX = 600;

/**
 * The mail as one line for the list: its subject, then its text, cut to `LINE_MAX`. A message from
 * any other app is returned as it is.
 */
export function mailAsLine(m: Msg): Msg {
  if (m.app !== 'Mail') return m;
  const text = [m.subject?.trim(), m.text.trim()].filter(Boolean).join('\n');
  return { ...m, text: text.slice(0, LINE_MAX) };
}
