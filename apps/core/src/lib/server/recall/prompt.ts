// What recall found, as the prompt every exit sends: one heading per section, in recall's order.
// A line's section comes from its cite; a new cite prefix fails the type check until it has one.
import { joinNames } from '#lib/reveal/sources.ts';
import { cannotSee, type MailState } from '../../cannot-see.ts';
import type { Part, PassagePart } from '../gate/types.ts';
import { fillSlots, withTheirWords, type SlottedLine, type TheirWords } from '../watch/context.ts';
import { here } from '../words.ts';
import type { Recalled } from './index.ts';
import { withWeekdays } from './weekdays.ts';

export const HEADINGS = {
  told: 'What they told Uuli',
  ahead: 'Coming up, in the time the question asks about',
  // The day a question asks about comes right after what they told Uuli, with its app time.
  day: 'Their day',
  // The person model heads its calendar lines with it, and recall a day ahead's coming events.
  calendar: 'Their calendar',
  apps: 'Their app time',
  cares: 'What matters to them',
  buckets:
    'Their buckets (the parts of their life, what each holds, and the calendar, account, address and money each uses)',
  believes: 'What Uuli believes',
  named: 'What the question names',
  people: 'Their people',
  memory: 'Memory closest to the question',
  list: 'Their list',
  topics: 'Their topics',
  ranked: 'Ranked items (strongest first)',
  passages: 'Word for word, from what Uuli keeps (documents, pages, messages, prompts)',
  reveal: 'Who the user is',
  // What a chat's read tools gave during the turn (`live/`), sent again with a re-ask.
  opened: `Read just now, on this ${here.computer}`
} as const;
export type Section = keyof typeof HEADINGS;

/** Every section, in the order a prompt gives them. */
export const SECTIONS = Object.keys(HEADINGS) as Section[];

/** Sections read as one sequence: a gap mid-section would mislead, so the fill closes them. */
export const ORDERED_SECTIONS: ReadonlySet<Section> = new Set<Section>([
  'day',
  'apps',
  'list',
  'ranked'
]);

/** Which section each cite prefix belongs to. */
const SECTION_OF = {
  // A claim the user made (`told:<claim id>`), or one of Uuli's (`claim:<claim id>`).
  told: 'told',
  claim: 'believes',
  cares: 'cares',
  bucket: 'buckets',
  where: 'buckets',
  thing: 'named',
  keeper: 'named',
  moment: 'named',
  person: 'people',
  people: 'people',
  node: 'memory',
  list: 'list',
  ahead: 'ahead',
  day: 'day',
  calendar: 'calendar',
  apps: 'apps',
  topic: 'topics',
  ranked: 'ranked',
  passage: 'passages',
  reveal: 'reveal',
  // What a chat's tools read or did during the turn (`live/`): a file, a folder or a repo; a page
  // or a search from the browsers' history; a change, a commit, a check or a command run in the
  // box, an install; the user's own rules. Each tool types its cite as `Cite`, so a new prefix
  // fails the type check until it has a section here.
  file: 'opened',
  folder: 'opened',
  repo: 'opened',
  history: 'opened',
  web: 'opened',
  change: 'opened',
  offer: 'opened',
  checks: 'opened',
  check: 'opened',
  command: 'opened',
  commit: 'opened',
  install: 'opened',
  rule: 'opened',
  // A line of an earlier chat, found or read whole (`live/chats.ts`).
  chat: 'opened',
  // Part of one of the user's own AI sessions (`live/ai-sessions.ts`).
  session: 'opened'
} as const satisfies Record<string, Section>;
export type CitePrefix = keyof typeof SECTION_OF;
/** A cite as a line carries it: a prefix alone, or the prefix and the id it rests on. */
export type Cite = CitePrefix | `${CitePrefix}:${string}`;

/** A cite: the prefix, then the id it rests on when there is one (`node:<id>`, `list`). */
export function cite(prefix: CitePrefix, id?: string): string {
  return id === undefined ? prefix : `${prefix}:${id}`;
}

/** A cite recall made with `cite()`, typed as a live line carries it (`live/known.ts`). */
export const asCite = (c: string): Cite => c as Cite;

/** Prefixes already logged as unknown, so a long chat logs each once. */
const unknownSaid = new Set<string>();

/**
 * A cite's prefix. One with no section (a tool's cite the type check missed) is read as something
 * opened during the turn and logged once, never thrown: a throw here once skipped the chat check
 * and failed a re-asked answer.
 */
function prefixOf(c: string): CitePrefix {
  const p = c.split(':', 1)[0];
  if (p in SECTION_OF) return p as CitePrefix;
  if (!unknownSaid.has(p)) {
    unknownSaid.add(p);
    console.error(`uuli: a cite with no section, read as opened just now: ${p}`);
  }
  return 'file';
}

/** The section a line goes under, by its cite. */
export function sectionOf(c: string): Section {
  return SECTION_OF[prefixOf(c)];
}

/** The told heading for the reveal and the Mirror, which send it last, so it says which wins. */
export const TOLD_HEADING = `${HEADINGS.told} (trust this over anything else here)`;

/** One told line as a prompt says it: "They told Uuli: ...". */
export const toldLine = (said: string): string => `They told Uuli: ${said}`;

/**
 * Someone else's words in a recalled line. `invite`: a calendar title, fenced where the gate
 * carries calendar. `passage`: words kept word for word, fenced with every name as written.
 */
export interface Fenced extends TheirWords {
  invite?: true;
  passage?: true;
}

/** A line of a block: its text with slots, or a passage kept word for word for the gate to fence. */
export interface BlockLine extends SlottedLine {
  passage?: PassagePart;
  /** The user's own words: only their own rules hold them (`OutboundLine.mine`). */
  mine?: true;
}

/** What the rules held in one section, by category and count only. */
export interface HeldIn {
  section: Section;
  category: string;
  n: number;
}

/**
 * A section that lost lines: `cut` for room, `failed` to read, or `not-asked` (a part of the day,
 * named so the AI never reads it as empty). `hours` runs from the first left out to the end hour.
 */
export interface Omitted {
  section: Section;
  why: 'cut' | 'failed' | 'not-asked';
  sent: number;
  of: number;
  hours?: [number, number];
  /** A list cut: how many items it left out under each heading, in the list's order. */
  under?: { heading: string; n: number }[];
}

/** The heading of the block that says what was left out, so a cut never reads as "you didn't". */
export const NOT_INCLUDED = 'What Uuli could not include';

const hour = (h: number) => `${String(h).padStart(2, '0')}:00`;

/** Why lines were left out, as the closing block says it. A failed read has its own sentence. */
const LEFT_OUT_BECAUSE: Record<Exclude<Omitted['why'], 'failed'>, string> = {
  cut: 'no room',
  'not-asked': 'not asked about'
};

/**
 * One line per section that lost lines (examples: test/recall.test.ts). A list cut names the
 * headings of what it left out, or the AI guesses the answer might be in the rest.
 */
export function omittedLines(omitted: Omitted[]): string[] {
  return omitted.map((o) =>
    o.why === 'failed'
      ? `${HEADINGS[o.section]} could not be read just now`
      : o.hours
        ? `${HEADINGS[o.section]}: ${hour(o.hours[0])} to ${hour(o.hours[1])} not included (${LEFT_OUT_BECAUSE[o.why]})`
        : o.under
          ? `${HEADINGS[o.section]}: ${o.sent} of ${o.of} items sent (${LEFT_OUT_BECAUSE[o.why]}); left out, last in its order: ${joinNames(o.under.map((u) => `${u.n} under ${u.heading}`))}`
          : `${HEADINGS[o.section]}: ${o.sent} of ${o.of} sent (${LEFT_OUT_BECAUSE[o.why]})`
  );
}

/** The heading of the block that says, by category and count, what the rules held in each section. */
export const HELD_HEADING = 'Context omitted from this request (counts only)';

/**
 * One line per section with omitted context: "Their list: 1 held". Uuli's own words.
 */
export function heldLines(held: HeldIn[]): string[] {
  const bySection = new Map<Section, Map<string, number>>();
  for (const h of held) {
    const counts = bySection.get(h.section) ?? new Map<string, number>();
    counts.set(h.category, (counts.get(h.category) ?? 0) + h.n);
    bySection.set(h.section, counts);
  }
  return [...bySection].map(([section, counts]) => {
    const n = [...counts.values()].reduce((a, b) => a + b, 0);
    return `${HEADINGS[section]}: ${n} held`;
  });
}

/**
 * The closing block: cuts and failed reads, sources read only in part, and with `unseen` what Uuli
 * cannot see, by the Mail switch (`mail`). Then, as Uuli's own words, what the rules held in each section (`held`).
 */
export function notIncluded(
  omitted: Omitted[],
  {
    unseen = false,
    mail,
    gaps = [],
    held = []
  }: { unseen?: boolean; mail?: MailState; gaps?: string[]; held?: HeldIn[] } = {}
): Part[] {
  const lines = [...omittedLines(omitted), ...gaps, ...(unseen ? [cannotSee(here, mail)] : [])];
  const said = heldLines(held);
  return [
    ...(lines.length ? [{ heading: NOT_INCLUDED, lines }] : []),
    ...(said.length ? [`${HELD_HEADING}:\n${said.join('\n')}`] : [])
  ];
}

/** Each section's lines in `HEADINGS` order; numbered (`[3] ...`) for a chat's Used line. */
function sectionLines(r: Pick<Recalled, 'evidence'>, numbered: boolean): [Section, BlockLine[]][] {
  const lines = new Map<Section, BlockLine[]>();
  for (const e of r.evidence) {
    const section = sectionOf(e.cite);
    const line: BlockLine = e.passage
      ? { text: e.text, passage: numbered ? { ...e.passage, n: e.n } : e.passage }
      : {
          text: numbered ? `[${e.n}] ${e.text}` : e.text,
          theirs: e.theirs,
          ...(e.mine ? { mine: e.mine } : {})
        };
    lines.set(section, [...(lines.get(section) ?? []), line]);
  }
  return SECTIONS.flatMap((s) => {
    const own = lines.get(s);
    return own ? [[s, own] as [Section, BlockLine[]]] : [];
  });
}

/** The `i`th fenced part's letter (A..Z, AA..): a letter, so never read as a line number. */
function letterOf(i: number): string {
  const last = String.fromCharCode(65 + (i % 26));
  return i < 26 ? last : `${letterOf(Math.floor(i / 26) - 1)}${last}`;
}

/** A line's room in the budget: as if their words stood inside it. The fence takes no room. */
export function roomOf(line: SlottedLine): number {
  return withTheirWords(line).length;
}

/**
 * The evidence as prompt parts, one per section, then what was not included. Someone else's words
 * leave the line as "(their words: A)" and follow the section as their own fenced part, so the
 * gate holds each apart.
 */
export function recallParts(
  r: Pick<Recalled, 'evidence' | 'omitted' | 'gaps'> & Partial<Pick<Recalled, 'heldIn'>>,
  { numbered = false } = {}
): Part[] {
  const letters = { given: 0 };
  const sections = sectionLines(r, numbered).flatMap(([s, lines]) =>
    slottedParts(HEADINGS[s], lines, letters)
  );
  return [...sections, ...notIncluded(r.omitted, { gaps: r.gaps, held: r.heldIn })];
}

/**
 * One block under a heading, in its order. A run of lines goes with each slot as "(their words:
 * A)", then each one's words as its own fenced part; a run of passages goes as the gate's passage
 * block. Only the first run carries the heading. `letters` counts across blocks, so a letter names
 * one part in the whole prompt.
 */
export function slottedParts(heading: string, lines: BlockLine[], letters = { given: 0 }): Part[] {
  const out: Part[] = [];
  const headed = () => (out.length ? {} : { heading });
  for (let i = 0; i < lines.length;) {
    if (lines[i].passage) {
      const passages: PassagePart[] = [];
      for (; i < lines.length && lines[i].passage; i++) passages.push(lines[i].passage!);
      out.push({ ...headed(), passages });
      continue;
    }
    const run: BlockLine[] = [];
    for (; i < lines.length && !lines[i].passage; i++) run.push(lines[i]);
    const fenced: Part[] = [];
    const said = run.map((line) => {
      const text = fillSlots(line, (t: Fenced) => {
        const letter = letterOf(letters.given++);
        // The user's own words go fenced as theirs, after "You:", never under someone's name.
        if (t.yours) {
          fenced.push({ yours: `[${letter}] ${t.words}` });
          return `(the user's words: ${letter})`;
        }
        fenced.push({
          theirs: `[${letter}] ${t.words}`,
          ...(t.who ? { who: t.who } : {}),
          ...(t.invite ? { invite: true as const } : {}),
          ...(t.passage ? { passage: true as const } : {})
        });
        return `(their words: ${letter})`;
      });
      // Each day in Uuli's own words carries its weekday (`withWeekdays`).
      const dated = withWeekdays(text);
      return line.mine ? { text: dated, mine: line.mine } : dated;
    });
    out.push({ ...headed(), lines: said }, ...fenced);
  }
  return out;
}
