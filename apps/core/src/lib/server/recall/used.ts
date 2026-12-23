// What a chat answer rested on: the AI declares the numbered lines it used in its answer's
// `sources` field (`ANSWER_SCHEMA` in `ask.ts`), and only the lines it names show as sources.
// Nothing is read from the answer's words.
import { os } from '@uuli/platform';
import { LIVE_TOOLS } from '../ai/purposes.ts';
import type { Recalled } from './index.ts';
import { sectionOf, type Section } from './prompt.ts';

/**
 * A read tool's name in brackets, "[read_calendar]": Uuli's own word for a tool, never the user's
 * to read (a blind run, 7 Dec), so it comes off what shows. Exact names only.
 */
export const TOOL_TAG = new RegExp(
  String.raw`[ \t]?\[(?:${Object.keys(LIVE_TOOLS).join('|')})\](?!\()`,
  'g'
);

/** The answer as it shows: without a bracketed tool name, and no more than one blank line. */
export const withoutToolTags = (answer: string): string =>
  answer
    .replace(TOOL_TAG, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

/** What a used line shows as when it has no name of its own: the sections with one cite for all. */
export const SECTION_SOURCE: Partial<Record<Section, string>> = {
  told: 'What you told Uuli',
  cares: 'What matters to you',
  buckets: 'Your buckets',
  people: 'Your people, from Photos',
  list: 'Tasks',
  day: 'Your day, as Uuli noted it',
  apps:
    os === 'linux'
      ? 'App time Uuli noted on this computer'
      : 'Your app time, from Screen Time and what Uuli noted'
};

/** The line with this number; a held or cut line's number names nothing. */
const lineNumbered = (r: Recalled, n: number) => r.evidence.find((e) => e.n === n);

/** The sources to show for the lines an answer used, each once, at most six. */
export function sourcesUsed(r: Recalled, used: number[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const n of used) {
    const e = lineNumbered(r, n);
    if (!e) continue;
    const name = e.label || SECTION_SOURCE[sectionOf(e.cite)];
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push(name);
    if (out.length === 6) break;
  }
  return out;
}

/**
 * The refs (`claim:<id>`, `item:<id>`, `event:<id>`) of every line an answer used, each once: the
 * chat's working set (`chat_messages.refs`), read again first for the next question.
 */
export function refsUsed(r: Recalled, used: number[]): string[] {
  const out = new Set<string>();
  for (const n of used) for (const ref of lineNumbered(r, n)?.refs ?? []) out.add(ref);
  return [...out];
}
