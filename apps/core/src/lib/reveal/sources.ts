import type { Evidence, Observation, SourceKind } from '@uuli/contract';
import type { Words } from '#lib/platform.ts';

/** What a source is called on screen. Short, and a person's word for it, not the scanner's. */
export const SOURCE_LABEL: Record<SourceKind, string> = {
  apps: 'Apps',
  system: 'This computer',
  tools: 'Tools',
  git: 'Git history',
  agents: 'AI agents',
  browser: 'Browser',
  files: 'Files',
  screenshots: 'Screenshots',
  music: 'Music',
  messages: 'Messages',
  calendar: 'Calendar',
  mail: 'Mail'
};

export function sourceLabel(source: SourceKind, words?: Words): string {
  return source === 'messages' && words?.system === 'Windows'
    ? words.chats.name
    : (SOURCE_LABEL[source] ?? source);
}

/** The distinct sources behind a set of evidence, in the order they appear. */
export function distinctSources(evidence: Evidence[]): SourceKind[] {
  return [...new Set(evidence.map((e) => e.source))];
}

/** "Git history and Browser", "Apps, Tools and Files". */
export function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** Why a claim is in, from its sources: "Calendar and Messages agree.", "From Messages." */
export function sourcesLine(sources: SourceKind[], words?: Words): string {
  const names = [...new Set(sources)].map((s) => sourceLabel(s, words));
  if (!names.length) return '';
  return names.length > 1 ? `${joinNames(names)} agree.` : `From ${names[0]}.`;
}

/** The line under a claim: its own why, or its sources where the why is a note for developers. */
export function whyLine(o: Pick<Observation, 'why' | 'evidence'>, words?: Words): string {
  const why = o.why?.trim() ?? '';
  return why && !/reveal lab/i.test(why)
    ? why
    : sourcesLine(distinctSources(o.evidence ?? []), words);
}

/** An ISO date, "2026-11-19": one date to a reader, never three numbers. */
const ISO_DATE = String.raw`\d{4}-\d{2}-\d{2}`;
const NUMBER_PARTS = new RegExp(
  String.raw`((?<![\p{L}\d])(?:${ISO_DATE}|(?:\d[\d,.]*\d|\d)(?:am|pm|%|x|k)?)(?![\p{L}\d]))`,
  'u'
);
const STARTS_WITH_DATE = new RegExp(String.raw`^${ISO_DATE}(?!\d)`);

/**
 * A part of a line of evidence: a word run, a number ("3,904", "7am", "40%") or an ISO date.
 * A renderer sets numbers and dates heavier, and keeps a date on one line.
 */
export interface LinePart {
  text: string;
  kind: 'words' | 'number' | 'date';
}

/**
 * Cuts a line of evidence where its numbers and dates are, so they can be set
 * heavier than the words around them: the number is the receipt.
 */
export function splitNumbers(detail: string): LinePart[] {
  return detail
    .split(NUMBER_PARTS)
    .filter((part) => part !== '')
    .map((text): LinePart => ({
      text,
      kind: STARTS_WITH_DATE.test(text) ? 'date' : /^\d/.test(text) ? 'number' : 'words'
    }));
}

/**
 * Cuts a value after each "/", "." or "_", so a value wider than its card can break
 * there ("CONTRIBUTING." then "md") and never inside a word. CSS alone cannot break
 * after a ".", so the renderer puts a break opportunity between the parts; the text is unchanged.
 */
export function valueBreaks(value: string): string[] {
  return value.split(/(?<=[/._])/).filter((part) => part !== '');
}

/** A highlight, read for the stage: a number that can land, or a word that names something. */
export interface Hero {
  /** The part set huge: "412", "3,904", "1". */
  figure: string;
  /** What trails it at a smaller size: "am", "tracks", "a day". */
  unit: string;
  /** A name paired with the figure from the highlights: "lumen". */
  label: string;
  /** The figure as a number, when it is one. */
  value: number | null;
}

/**
 * Turns an observation's `highlights` into at most three hero figures. Numbers
 * lead; a plain word is paired with a number as its label when the counts
 * match ("412" with "lumen"), and otherwise stands as a figure of its own only
 * when there are no numbers at all.
 */
export function readHeroes(highlights: string[] | undefined): Hero[] {
  const figures: Hero[] = [];
  const words: string[] = [];
  for (const raw of highlights ?? []) {
    const h = raw.trim();
    // Dates and file categories such as “3D files” are names, even with a leading digit.
    const m =
      STARTS_WITH_DATE.test(h) || /^[23]D\b/i.test(h) ? null : /^(\d[\d,.]*)\s*(.*)$/.exec(h);
    if (m) {
      const value = Number(m[1].replace(/,/g, ''));
      figures.push({
        figure: m[1],
        unit: m[2],
        label: '',
        value: Number.isFinite(value) ? value : null
      });
    } else if (h) words.push(h);
  }
  if (figures.length === 0) {
    return words.slice(0, 3).map((w) => ({ figure: w, unit: '', label: '', value: null }));
  }
  const shown = figures.slice(0, 3);
  if (words.length === figures.length) shown.forEach((f, i) => (f.label = words[i]));
  return shown;
}

/** "other-people" as a person would write it. */
export function categoryName(slug: string): string {
  const words = slug.replace(/[-_]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
