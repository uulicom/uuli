import type { SourceKind } from '@uuli/contract';

/**
 * What an armed Forget button asks: the source's label inside a sentence ("Forget your files?").
 * Only the first letter is lowered, and only when the second is lowercase, so a label that opens
 * with capitals ("AI agents") keeps them. A row's title shows the label as it is.
 */
export function forgetQuestion(label: string): string {
  const inSentence = /^\p{Lu}\p{Ll}/u.test(label) ? label[0].toLowerCase() + label.slice(1) : label;
  return `Forget ${inSentence}?`;
}

const AGAIN = 'Forgotten. Uuli reads it again at the next scan if it is on.';

/**
 * What a row says once its source is forgotten: what the next read brings back
 * (`test/forget.test.ts` reads each source after a Forget). A scan reads its items again
 * from scratch. A source the watcher reads by cursor keeps its cursor, so what it noted in the Day
 * stays out; Messages is read only that way, so only new messages come back (re-reading them
 * would bring back a past breather's). The calendar's whole window is read again at every read.
 */
export const FORGOTTEN: Record<SourceKind, string> = {
  apps: `${AGAIN} Past time in apps stays out of your Day.`,
  system: AGAIN,
  tools: AGAIN,
  git: AGAIN,
  agents: `${AGAIN} Past AI sessions stay out of your Day.`,
  browser: `${AGAIN} Past visits stay out of your Day.`,
  files: `${AGAIN} Past file changes stay out of your Day.`,
  screenshots: AGAIN,
  music: AGAIN,
  messages: 'Forgotten. Uuli reads only new messages from now on, if Messages is on.',
  calendar: AGAIN,
  mail: `${AGAIN} Past mail stays out of your Day and is not kept again.`
};
