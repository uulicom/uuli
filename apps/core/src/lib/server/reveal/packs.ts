// The fast reveal's evidence packs, in two parts: patterns, which clear `PATTERN_BAR` (seen across
// weeks, or in two kinds of source), and moments, which do not and go dated, as "one sitting" or a
// short run. The bar is applied here in code, so one busy night never reaches the AI as a habit.
// Pages weigh their active minutes (`browser.ts`). Sign-in and error pages never come. Built in plain code with no model,
// so they cost seconds on any Mac. Every line passes the door's rules on the way in and the reveal's
// gate on the way out; what other people wrote goes as passages the gate fences.
import {
  addDays,
  clock,
  dateWords,
  dayOf,
  isDay,
  monthWords,
  startOfDay,
  weekdayOf,
  WEEKDAYS,
  type AccessChoice,
  type Day,
  type RawItem,
  type SourceKind,
  type SubjectId,
  type Topic,
  type Withheld
} from '@uuli/contract';
import {
  decide,
  looksLikeOneTimeCode,
  looksSecret,
  rulesFor,
  runScanOffThread
} from '@uuli/funnel';
import { breathe, memory, type PassageRow } from '@uuli/memory';
import { joinWithheld, openGate, passageJudged } from '../gate/index.ts';
import type { Part, PassagePart } from '../gate/types.ts';
import { NO_HOME, readHome } from '../homes.ts';
import { readPeople } from '../people.ts';
import { cueWords, unsettledRoles, type RoleDoubt } from '../life/relations.ts';
import { openRoles } from '../truth/relation.ts';
import { closePeople, directExample } from './close-people.ts';
import type { RevealDiagnostics } from './diagnostics.ts';
import type { HeardLine } from './relations.ts';
import { samplePassages, type SampledPassage } from './sample-passages.ts';
import { passageLine } from '../recall/passages.ts';
import {
  asidesOf,
  evidenceItems,
  listedItems,
  type EvidenceItem,
  type ItemAside
} from '../passages/item-aside.ts';
import { slottedParts, type BlockLine } from '../recall/prompt.ts';
import { activityOf, Cites, projectOf, seriesOf } from '../truth/about.ts';
import { topicsAcrossKinds, topicsSummary } from '../topics-stage.ts';
import { readableNow } from '../folder-access.ts';

/** The sources read directly, the fast way: no Spotlight walk, no document text, no model. */
export const FAST_SOURCES: SourceKind[] = ['browser', 'git', 'agents', 'calendar'];

// Only the measured subject recurs. Examples under it have no spread of their own.
export type EvidenceLine = BlockLine & { scope?: 'subject' | 'context'; person?: string };
type ScanLine = Pick<EvidenceLine, 'text' | 'scope'> & { pack: string };

export interface Pack {
  id: string;
  /** Whether its lines cleared `PATTERN_BAR`, or are moments: dated, only a moment or a question. */
  kind: 'pattern' | 'moment';
  /** What the chapter written from it is about. */
  angle: string;
  /** Its lines as the gate kept them; a passage goes as the gate's passage part. */
  lines: EvidenceLine[];
  /** How long it reads, their words inline. */
  chars: number;
}

export interface Packs {
  /** Background counts, one line each, as the gate kept them. */
  profile: string[];
  packs: Pack[];
  /** How long all of it reads, their words inline. */
  chars: number;
  /** What the door's rules and the gate held while building, for the first call's ledger row. */
  withheld: Withheld[];
  ms: { scan: number; build: number };
  scanned: number;
  /**
   * The ids behind each tag a line carries ("P1": a person, "R1": a project, "Q1": something gone
   * quiet, "C1": a repeating event): a truth cites tags, and its claim is about these ids.
   */
  cites: Record<string, string[]>;
  /** The tags found only on moment lines ("M3", or a repo's "R2" under the bar): a truth citing only these is a moment. */
  momentTags: string[];
  /**
   * The tags of list items still open ("L1"): a message that is an item's evidence carries the
   * item's state in its head (`passages/item-aside.ts`). A truth resting only on these is still open.
   */
  openTags?: string[];
  /**
   * Each person tag's lines as the gate kept them ("P1": what they and the user wrote): what the
   * AI reads who someone is from, and where code finds the words it cites (`reveal/relations.ts`).
   */
  heard?: Record<string, HeardLine[]>;
}

/** How widely a subject was seen: its distinct weeks, and how many kinds of source it came from. */
export interface Spread {
  weeks: number;
  sources: number;
}

/**
 * The bar a line clears before the AI may read it as a pattern: seen in at least `weeks` distinct
 * weeks, or in at least `sources` kinds of source (pages, code, AI prompts, the calendar) spanning
 * at least `weeksWithSources` weeks. Below it, a line is a moment. The numbers are a measurement on
 * one person's reveals, not a published threshold.
 */
export const PATTERN_BAR = { weeks: 3, sources: 2, weeksWithSources: 2 } as const;

export const isPattern = (s: Spread): boolean =>
  s.weeks >= PATTERN_BAR.weeks ||
  (s.sources >= PATTERN_BAR.sources && s.weeks >= PATTERN_BAR.weeksWithSources);

/** The two parts' headings: the AI is told the bar in the words the code applies. */
export const PATTERNS_HEADING = `The patterns: each seen in at least ${PATTERN_BAR.weeks} different weeks, or in ${PATTERN_BAR.sources} kinds of source over ${PATTERN_BAR.weeksWithSources} weeks or more. A truth, a chapter and the headline rest only on these.`;
export const MOMENTS_HEADING =
  'The moments: one sitting or a short run, under the bar for a pattern. Each may appear only as a dated moment or as a question, never as a trait, a habit or a chapter.';

/** The packs as the prompt's parts: the profile, then the patterns, then the moments. */
export function packsParts(p: Packs): Part[] {
  const letters = { given: 0 };
  const part = (kind: Pack['kind']) =>
    p.packs
      .filter((pk) => pk.kind === kind)
      .flatMap((pk) => slottedParts(pk.angle, pk.lines, letters));
  const patterns = part('pattern');
  const moments = part('moment');
  return [
    ...(p.profile.length ? [{ heading: 'Profile (background counts)', lines: p.profile }] : []),
    ...(patterns.length ? [PATTERNS_HEADING, ...patterns] : []),
    ...(moments.length ? [MOMENTS_HEADING, ...moments] : [])
  ];
}

/** The tags on moment lines that no pattern line carries: what a truth citing only these rests on. */
export function momentOnlyTags(packs: Pick<Pack, 'kind' | 'lines'>[]): string[] {
  const tagsOf = (kind: Pack['kind']) =>
    new Set(
      packs
        .filter((pk) => pk.kind === kind)
        .flatMap((pk) => pk.lines.flatMap((l) => [...l.text.matchAll(/\[([A-Z]\d+)\]/g)]))
        .map((m) => m[1])
    );
  const onPatterns = tagsOf('pattern');
  return [...tagsOf('moment')].filter((t) => !onPatterns.has(t));
}

const DAY = 86_400_000;

/** Their own clock: "Tue 14 Oct, 1:12 AM". */
function when(at: Date | string | null | undefined): string {
  if (!at) return 'undated';
  const d = new Date(at);
  return `${WEEKDAYS[d.getDay()].slice(0, 3)} ${dateWords(dayOf(d), d)}, ${clock(d)}`;
}

/** A month as a number to group by: year times 12 plus the month. */
const monthOf = (at: Date) => at.getFullYear() * 12 + at.getMonth();
const clip = (s: string, n: number) =>
  s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s.replace(/\s+/g, ' ');

export interface Moment {
  /** Its last time: a page's or search's latest visit. */
  at: Date;
  /** Where it came from: a subject seen in two kinds of source is surer than one. */
  source: SourceKind;
  kind: string;
  text: string;
  repo?: string;
  /** A commit an AI agent made with the user: the agent's hours, not theirs. */
  agent?: boolean;
  /**
   * A page's active minutes or a search's times in the browser's window (each minute with a visit
   * once, 2026-12-08); 1 for anything else.
   */
  minutes: number;
  /** The weeks it was seen in and its first time, where the browser gave every visit's time. */
  weeks?: number;
  first?: Date;
  /** Active minutes per month (`monthOf`), from a page's or search's month facts. */
  months?: Map<number, number>;
}

/** A moment from a scanned item, with the counts the browser scanner gave it. */
export function momentOf(i: RawItem & { at: string }): Moment {
  const f = i.facts ?? {};
  const months = new Map<number, number>();
  for (const [k, v] of Object.entries(f)) {
    const m = /^m(\d{4})-(\d{2})$/.exec(k);
    if (m && typeof v === 'number' && v > 0) months.set(Number(m[1]) * 12 + Number(m[2]) - 1, v);
  }
  return {
    at: new Date(i.at),
    source: i.source,
    kind: i.kind,
    text: clip(i.body ?? i.label, 160),
    repo: typeof f.repo === 'string' ? f.repo.split('/').pop() : undefined,
    ...(f.agent === true ? { agent: true } : {}),
    // A page scanned before 2026-12-08 still says visits.
    minutes: Math.max(1, Number(i.kind === 'search' ? f.times : (f.minutes ?? f.visits)) || 1),
    ...(typeof f.weeks === 'number' && f.weeks > 0 ? { weeks: f.weeks } : {}),
    ...(isDay(f.first) ? { first: startOfDay(f.first) } : {}),
    ...(months.size ? { months } : {})
  };
}

/**
 * A page whose title holds a secret or a one-time code: it never reaches the packs. Its minutes
 * still count in the site's. No title is read for what it means: a sign-in or error page is the
 * user's AI's to weigh (docs/decisions/2026-12-09_the-list-reads-no-words-without-your-ai.md).
 */
export const isNoisePage = (m: Pick<Moment, 'kind' | 'text'>): boolean =>
  m.kind === 'page' && (looksSecret(m.text) || looksLikeOneTimeCode(m.text));

/** Words of four letters or more a line is about, less the plain ones and a page's site. */
function wordsOf(m: Pick<Moment, 'kind' | 'text' | 'repo'>): Set<string> {
  // Read once per line: the packs ask for a line's words three times over tens of thousands of
  // lines, on the server's thread. A cached set is never changed by a caller.
  const known = wordsSeen.get(m);
  if (known) return known;
  const title = m.kind === 'page' ? m.text.replace(/\s*\([^()]*\)?$/, '') : m.text;
  const words = [title, m.repo ?? '']
    .flatMap((t) => t.toLowerCase().match(/\p{L}{4,}/gu) ?? [])
    .filter((w) => !PLAIN.has(w));
  const out = new Set(words);
  wordsSeen.set(m, out);
  return out;
}
const wordsSeen = new WeakMap<object, Set<string>>();

/**
 * Each word's spread across every moment: its weeks (at least those of its widest line, and those
 * of each line's first and last time) and the kinds of source it came from.
 */
export function subjectSpread(moments: Moment[]): Map<string, Spread> {
  const by = new Map<string, { weeks: Set<Day>; most: number; sources: Set<SourceKind> }>();
  for (const m of moments) {
    // Its two weeks once per line, not once per word.
    const [from, to] = [weekOf(m.first ?? m.at), weekOf(m.at)];
    for (const w of wordsOf(m)) {
      const o = by.get(w) ?? { weeks: new Set<Day>(), most: 0, sources: new Set<SourceKind>() };
      o.weeks.add(from).add(to);
      o.most = Math.max(o.most, m.weeks ?? 1);
      o.sources.add(m.source);
      by.set(w, o);
    }
  }
  return new Map(
    [...by].map(([w, o]) => [w, { weeks: Math.max(o.most, o.weeks.size), sources: o.sources.size }])
  );
}

/** A page's or search's spread: its own weeks, and the most kinds of source any of its words came from. */
function lineSpread(m: Moment, spread: ReadonlyMap<string, Spread>): Spread {
  const sources = Math.max(1, ...[...wordsOf(m)].map((w) => spread.get(w)?.sources ?? 1));
  return { weeks: m.weeks ?? 1, sources };
}

/** A topic's spread: its months (each at least a week) or its first and last weeks, and its sources. */
function topicSpread(t: Topic): Spread {
  const months = Object.values(t.months).filter((n) => n > 0).length;
  const ends = [t.first, t.last].flatMap((x) => (x ? [weekOf(new Date(x))] : []));
  return { weeks: Math.max(months, new Set(ends).size, 1), sources: new Set(t.sources).size };
}

/** The local week a time falls in, named by its Monday. */
function weekOf(at: Date): Day {
  const day = dayOf(at);
  // Worked out once per day: the packs ask it tens of thousands of times on the server's thread.
  let week = weeks.get(day);
  if (!week) {
    week = addDays(day, -((weekdayOf(day) + 6) % 7));
    if (weeks.size > 5_000) weeks.clear();
    weeks.set(day, week);
  }
  return week;
}
const weeks = new Map<Day, Day>();

/**
 * How long a page or search has been coming up: " (seen in 6 weeks, 2 Jun to 28 Nov)". Nothing for
 * one seen in a single week, or with no visit times.
 */
function seen(m: Moment, now: Date): string {
  if (!m.weeks || m.weeks < 2 || !m.first) return '';
  return ` (seen in ${m.weeks} weeks, ${dateWords(dayOf(m.first), now)} to ${dateWords(dayOf(m.at), now)})`;
}

/** Where each repo is hosted and who owns it there, by the label its commits carry. */
export type Owners = Map<string, { owner: string; host: string }>;

export function ownersOf(items: RawItem[]): Owners {
  const out: Owners = new Map();
  for (const i of items) {
    if (i.source !== 'git' || i.kind !== 'repo' || out.has(i.label)) continue;
    const owner = typeof i.facts?.owner === 'string' ? i.facts.owner : '';
    const host = typeof i.facts?.host === 'string' ? i.facts.host : '';
    if (owner) out.set(i.label, { owner, host });
  }
  return out;
}

/**
 * Who owns a repo, in words (2026-12-08): a repo under a company's account is work for that
 * company, and without this the reveal read a team's products as the person's own.
 */
export function ownedBy(owners: Owners, repo: string): string {
  const o = owners.get(repo);
  if (!o) return 'no hosted copy found';
  return `owned by the ${o.host ? `${o.host} ` : ''}account "${o.owner}"`;
}

/**
 * The profile, from this read and nothing older: where their screen time goes (from memory, the
 * one slow source), their top sites and platforms, their repos, their AI sessions and the shape of
 * their calendar. Counts, as background for the chapters. A repo and a repeating event carry the
 * tag of what they stand for.
 */
function profileFrom(
  items: RawItem[],
  apps: RawItem[],
  calendar: boolean,
  cites: Cites,
  owners: Owners
): string {
  const tagOf = (i: RawItem) =>
    i.source === 'git' && i.kind === 'repo'
      ? cites.tag('R', [projectOf(i.label)])
      : i.source === 'calendar' && i.kind === 'recurring'
        ? cites.tag('C', seriesOf(i.key))
        : '';
  const top = (list: RawItem[], n: number) =>
    [...list]
      .sort((a, b) => b.weight - a.weight)
      .slice(0, n)
      .map((i) => {
        const owned =
          i.source === 'git' && i.kind === 'repo' ? ` (${ownedBy(owners, i.label)})` : '';
        return `- ${clip(i.text ?? i.label, 200)}${owned}${tagOf(i) ? ` ${tagOf(i)}` : ''}`;
      });
  const of = (source: string, kind?: string) =>
    items.filter((i) => i.source === source && (!kind || i.kind === kind));
  const sections: [string, string[]][] = [
    [
      'Screen time, last 30 days',
      top(
        apps.filter((i) => i.kind === 'screen-time'),
        12
      )
    ],
    ['Sites they visit most, last 30 days', top(of('browser', 'domain'), 15)],
    ['Platforms', top(of('browser', 'platform'), 8)],
    ['Their code', top(of('git', 'repo'), 8)],
    ['Their AI sessions', top(of('agents'), 5)],
    // Calendar titles only where the reveal's gate carries them.
    ['Their calendar', calendar ? top(of('calendar'), 8) : []]
  ];
  return sections
    .filter(([, lines]) => lines.length)
    .map(([h, lines]) => `## ${h}\n${lines.join('\n')}`)
    .join('\n')
    .slice(0, 9_000);
}

/** Searches grouped into sessions: a gap of 25 minutes or more starts a new chain. */
function chains(searches: Moment[]): Moment[][] {
  const sorted = [...searches].sort((a, b) => a.at.getTime() - b.at.getTime());
  const out: Moment[][] = [];
  let cur: Moment[] = [];
  for (const s of sorted) {
    if (cur.length && s.at.getTime() - cur[cur.length - 1].at.getTime() > 25 * 60_000) {
      out.push(cur);
      cur = [];
    }
    cur.push(s);
  }
  if (cur.length) out.push(cur);
  return out;
}

/** Take examples across the full run of active weeks, then fill unused places evenly. */
function acrossWeeks<T extends { at: Date }>(items: T[], limit: number): T[] {
  const newest = [...items].sort((a, b) => b.at.getTime() - a.at.getTime());
  if (newest.length <= limit) return newest;
  const weeks = Map.groupBy(newest, (item) => weekOf(item.at));
  const groups = [...weeks.values()];
  if (groups.length > limit)
    return Array.from(
      { length: limit },
      (_, i) => groups[Math.round((i * (groups.length - 1)) / (limit - 1))][0]
    );
  const picked: T[] = [];
  for (let round = 0; picked.length < limit; round++) {
    for (const group of groups) {
      if (group[round]) picked.push(group[round]);
      if (picked.length === limit) break;
    }
  }
  return picked.sort((a, b) => b.at.getTime() - a.at.getTime());
}

/** How many prompts to their AI the packs carry. */
export const ASKED = 12;
/** Pages and searches seen across the most weeks, and words, in the steady pack. */
export const STEADY = 15;
const STEADY_WORDS = 10;
/** Pages and searches first seen this month, kept beside the steady ones. */
export const FRESH = 5;
/** Topic lines in the packs, when this run has topics. */
export const TOPIC_LINES = 24;
/** Days with no mention after which a word that filled earlier months has gone quiet. */
export const QUIET_DAYS = 60;
/** Words too plain to say what someone did. */
const PLAIN = new Set(
  (
    'about after again best beginner beginners from guide have help into just like more near ' +
    'next online over review results some than that their them then there these they this ' +
    'what when where which while with your free how why does make made using used ' +
    'january february march april june july august september october november december ' +
    'spring summer autumn winter fall season week weeks month today tonight http https html'
  ).split(' ')
);

/**
 * Words that filled earlier months (three or more pages and searches) and have not come up in
 * `QUIET_DAYS`: what they used to do. A word mostly said alongside one already picked is left out.
 */
export function goneQuiet(
  moments: { at: Date; kind: string; text: string }[],
  now: number,
  max = 5
): { word: string; n: number; last: Date }[] {
  const recent = new Set<string>();
  const old = new Map<string, { seen: Set<number>; last: Date }>();
  moments.forEach((m, i) => {
    if (m.kind !== 'search' && m.kind !== 'page') return;
    const words = new Set(
      (m.text.toLowerCase().match(/\p{L}{4,}/gu) ?? []).filter((w) => !PLAIN.has(w))
    );
    const quiet = now - m.at.getTime() >= QUIET_DAYS * DAY;
    for (const w of words) {
      if (!quiet) {
        recent.add(w);
        continue;
      }
      const o = old.get(w) ?? { seen: new Set<number>(), last: m.at };
      o.seen.add(i);
      if (m.at > o.last) o.last = m.at;
      old.set(w, o);
    }
  });
  const picked: { word: string; n: number; last: Date; seen: Set<number> }[] = [];
  const ranked = [...old]
    .filter(([w, o]) => o.seen.size >= 3 && !recent.has(w))
    .sort((a, b) => b[1].seen.size - a[1].seen.size || a[0].localeCompare(b[0]));
  for (const [word, o] of ranked) {
    if (picked.length >= max) break;
    const overlap = picked.some(
      (p) => [...o.seen].filter((i) => p.seen.has(i)).length >= o.seen.size * 0.6
    );
    if (!overlap) picked.push({ word, n: o.seen.size, last: o.last, seen: o.seen });
  }
  return picked.map(({ word, n, last }) => ({ word, n, last }));
}

/**
 * Words that come up across the most weeks in pages and searches: in two or more of them, over at
 * least two weeks. A word's weeks are at least those of its busiest page, and at least the weeks
 * its pages were first and last seen in. A word mostly said alongside one already picked is left
 * out; a page's site, in brackets after its title, is not its words.
 */
export function steadyWords(
  moments: Pick<Moment, 'at' | 'kind' | 'text' | 'weeks' | 'first'>[],
  max = STEADY_WORDS
): { word: string; items: number; weeks: number; first: Date; last: Date }[] {
  const byWord = new Map<
    string,
    { seen: Set<number>; most: number; weeks: Set<Day>; first: Date; last: Date }
  >();
  moments.forEach((m, i) => {
    if (m.kind !== 'search' && m.kind !== 'page') return;
    const first = m.first ?? m.at;
    const [from, to] = [weekOf(first), weekOf(m.at)];
    for (const w of wordsOf(m)) {
      const o = byWord.get(w) ?? { seen: new Set(), most: 0, weeks: new Set(), first, last: m.at };
      o.seen.add(i);
      o.most = Math.max(o.most, m.weeks ?? 1);
      o.weeks.add(from).add(to);
      if (first < o.first) o.first = first;
      if (m.at > o.last) o.last = m.at;
      byWord.set(w, o);
    }
  });
  const weeksOf = (o: { most: number; weeks: Set<Day> }) => Math.max(o.most, o.weeks.size);
  const ranked = [...byWord]
    .filter(([, o]) => o.seen.size >= 2 && weeksOf(o) >= 2)
    .sort(
      (a, b) =>
        weeksOf(b[1]) - weeksOf(a[1]) || b[1].seen.size - a[1].seen.size || a[0].localeCompare(b[0])
    );
  const picked: { word: string; seen: Set<number>; o: (typeof ranked)[number][1] }[] = [];
  for (const [word, o] of ranked) {
    if (picked.length >= max) break;
    const overlap = picked.some(
      (p) => [...o.seen].filter((i) => p.seen.has(i)).length >= o.seen.size * 0.6
    );
    if (!overlap) picked.push({ word, seen: o.seen, o });
  }
  return picked.map(({ word, o }) => ({
    word,
    items: o.seen.size,
    weeks: weeksOf(o),
    first: o.first,
    last: o.last
  }));
}

/** Moment lines at most, newest first: enough to ask about, never enough to outweigh the patterns. */
export const MOMENT_LINES = 24;
/** Search chains among the moments. */
const CHAINS = 8;

/**
 * The packs' lines from the scan's moments as the door kept them, each pack a pattern or a moment
 * pack: the work, what they asked their AI, month by month, after midnight, what is steady, this
 * run's topics, and the moments under `PATTERN_BAR`. Each line is for the gate to keep or hold.
 * `owners` gives each repo's owner where it is hosted, so a repo line says whose work it is.
 */
export function momentLines(
  all: Moment[],
  now: number,
  cites: Cites,
  topics: Topic[] = [],
  owners: Owners = new Map()
): ScanLine[] {
  const parts = momentParts(all, now, cites, topics, owners);
  for (;;) {
    const r = parts.next();
    if (r.done) return r.value;
  }
}

/**
 * `momentLines`, giving the server's thread back between its parts: on a big Mac they held it for
 * 130 ms together.
 */
export async function momentLinesInTurns(
  ...args: Parameters<typeof momentLines>
): Promise<ScanLine[]> {
  const parts = momentParts(...args);
  for (;;) {
    const r = parts.next();
    if (r.done) return r.value;
    await breathe();
  }
}

/** `momentLines` part by part: it pauses (`yield`) between parts and returns the lines. */
function* momentParts(
  all: Moment[],
  now: number,
  cites: Cites,
  topics: Topic[] = [],
  owners: Owners = new Map()
): Generator<void, ScanLine[]> {
  const moments = all.filter((m) => !isNoisePage(m));
  const lines: ScanLine[] = [];
  const add = (pack: string, text: string, scope?: EvidenceLine['scope']) =>
    lines.push({ pack, text, ...(scope ? { scope } : {}) });
  const tagged = (tag: string) => (tag ? ` ${tag}` : '');
  const byKind = (k: string) => moments.filter((m) => m.kind === k);
  const nowAt = new Date(now);
  const often = (x: Moment) => `${x.minutes} ${x.kind === 'search' ? 'times' : 'minutes'}`;
  const spread = subjectSpread(moments);
  // Lines under the bar, gathered here and given dated, newest first, each with a tag of its own
  // so a truth that cites only moments can be found after writing.
  const under: { at: Date; text: string }[] = [];
  const moment = (at: Date, text: string) => under.push({ at, text });

  yield;
  // 1. Search chains: each is one sitting, however long, so each is a moment.
  const holes = chains(byKind('search').filter((s) => now - s.at.getTime() < 183 * DAY))
    .filter((c) => c.length >= 3)
    .sort((a, b) => b.length - a.length)
    .slice(0, CHAINS);
  for (const c of holes)
    moment(
      c[0].at,
      `one sitting, ${c.length} searches: ${c
        .slice(0, 9)
        .map((s) => `"${clip(s.text, 70)}"`)
        .join(' → ')}`
    );

  yield;
  // 2. The work: each repo's arc, whose it is, and the subjects in their own words. A repo worked
  // on in fewer weeks than the bar is a moment.
  const repos = new Map<string, Moment[]>();
  for (const c of byKind('commit')) {
    const r = c.repo ?? 'a repo';
    const group = repos.get(r);
    if (group) group.push(c);
    else repos.set(r, [c]);
  }
  const rankedRepos = [...repos]
    .map(([repo, cs]) => ({
      repo,
      cs,
      weeks: new Set(cs.map((c) => weekOf(c.at))).size
    }))
    .sort((a, b) => b.weeks - a.weeks || b.cs.length - a.cs.length || a.repo.localeCompare(b.repo));
  for (const { repo, cs, weeks } of rankedRepos.slice(0, 8)) {
    cs.sort((a, b) => a.at.getTime() - b.at.getTime());
    const tag = tagged(cites.tag('R', [projectOf(repo)]));
    const owner = `, ${ownedBy(owners, repo)}`;
    const sources = Math.max(
      1,
      ...[...wordsOf({ kind: 'commit', text: '', repo })].map((w) => spread.get(w)?.sources ?? 1)
    );
    if (!isPattern({ weeks, sources })) {
      const days = new Set(cs.map((c) => dayOf(c.at))).size;
      moment(
        cs[0].at,
        `${repo}${owner}${tag}: ${cs.length} commits, ${days === 1 ? 'on one day' : `on ${days} days in ${weeks} ${weeks === 1 ? 'week' : 'weeks'}, not yet a pattern`}: ${cs
          .slice(-3)
          .map((c) => `"${clip(c.text, 80)}"`)
          .join(', ')}`
      );
      continue;
    }
    // An agent's commits are counted apart: its hours at night are not the user's.
    const agentN = cs.filter((c) => c.agent).length;
    const late = cs.filter((c) => !c.agent && c.at.getHours() < 5).length;
    const agentLate = cs.filter((c) => c.agent && c.at.getHours() < 5).length;
    add(
      'work',
      `### ${repo}${owner}${tag}: ${cs.length} commits in ${weeks} weeks, from ${when(cs[0].at)} to ${when(cs[cs.length - 1].at)}` +
        (agentN
          ? `, ${agentN} of them made with an AI agent; ${late} of the user's own between midnight and 5am, and ${agentLate} of the agent's, which are the agent's hours, not the user's`
          : `, ${late} between midnight and 5am`),
      'subject'
    );
    for (const c of acrossWeeks(cs, 5).reverse())
      add('work', `- ${when(c.at)}: "${clip(c.text, 110)}"${c.agent ? ' (with an AI agent)' : ''}`);
  }
  // What they ask their AI is a pack of its own, and a short one: a run of prompts about one task
  // once outweighed what their calendar and their people said they do.
  let momentNumber = 0;
  const nextMoment = () => `[M${++momentNumber}]`;
  for (const p of acrossWeeks(byKind('prompt'), ASKED))
    add('asked', `- ${when(p.at)}: "${clip(p.text, 160)}" ${nextMoment()}`);

  yield;
  // 3. Then and now: what filled each month for nine months, only from what clears the bar, so a
  // month is never named for one sitting in it.
  const browsed = moments.filter((x) => x.kind === 'search' || x.kind === 'page');
  const lasting = browsed.filter((x) => isPattern(lineSpread(x, spread)));
  const byMonth = new Map<number, { x: Moment; n: number }[]>();
  for (const x of lasting) {
    for (const [k, n] of x.months ?? [[monthOf(x.at), x.minutes] as const]) {
      const list = byMonth.get(k);
      if (list) list.push({ x, n });
      else byMonth.set(k, [{ x, n }]);
    }
  }
  for (let m = 8; m >= 0; m--) {
    const d = new Date(now);
    d.setDate(1);
    d.setMonth(d.getMonth() - m);
    const inMonth = byMonth.get(monthOf(d)) ?? [];
    if (!inMonth.length) continue;
    const sample = [...inMonth]
      .sort((a, b) => b.n - a.n)
      .slice(0, 14)
      .map((e) => `"${clip(e.x.text, 60)}"`);
    add('seasons', `- ${monthWords(d)}: ${sample.join(', ')}`, 'context');
  }
  for (const q of goneQuiet(moments, now))
    add(
      'seasons',
      `- Gone quiet${tagged(cites.tag('Q', [activityOf(q.word)]))}: "${q.word}" filled ${q.n} pages and searches, the last on ${when(q.last)}, and nothing since: something they used to do, or finished. That is when they last looked, not when they stopped.`,
      'context'
    );

  yield;
  // 4. Late nights: a pattern only when the user's own (not an agent's) nights span the bar;
  // otherwise the newest few are moments.
  const ownNights = moments.filter(
    (x) => !x.agent && x.at.getHours() < 4 && now - x.at.getTime() < 120 * DAY
  );
  const nights: Spread = {
    weeks: new Set(ownNights.map((x) => weekOf(x.at))).size,
    sources: new Set(ownNights.map((x) => x.source)).size
  };
  if (isPattern(nights)) {
    add(
      'night',
      `Activity after midnight across ${nights.weeks} weeks in the last 120 days, excluding agent commits.`,
      'subject'
    );
    for (const x of acrossWeeks(ownNights, 45))
      add('night', `- ${when(x.at)} ${x.kind}: "${clip(x.text, 110)}"${seen(x, nowAt)}`);
  } else
    for (const x of acrossWeeks(ownNights, 3))
      moment(x.at, `after midnight, one ${x.kind}: "${clip(x.text, 110)}"`);

  // 4b. Steady: what clears the bar, longest first. A page or search seen in some weeks but under
  // the bar is a moment, and so is something new this month.
  const ranked = [...browsed].sort(
    (a, b) =>
      (b.weeks ?? 0) - (a.weeks ?? 0) || b.minutes - a.minutes || b.at.getTime() - a.at.getTime()
  );
  const steady = ranked.filter((x) => isPattern(lineSpread(x, spread))).slice(0, STEADY);
  for (const x of steady)
    add('steady', `- ${x.kind}: "${clip(x.text, 110)}", ${often(x)}${seen(x, nowAt)}`, 'subject');
  for (const w of steadyWords(browsed, STEADY_WORDS)) {
    const sources = spread.get(w.word)?.sources ?? 1;
    if (!isPattern({ weeks: w.weeks, sources })) continue;
    add(
      'steady',
      `- The word "${w.word}": in ${w.items} pages and searches across at least ${w.weeks} weeks, ${dateWords(dayOf(w.first), nowAt)} to ${dateWords(dayOf(w.last), nowAt)}${sources > 1 ? `, and in ${sources} kinds of source` : ''}`,
      'context'
    );
  }
  const shortRuns = ranked
    .filter((x) => (x.weeks ?? 0) >= 2 && !steady.includes(x) && !isPattern(lineSpread(x, spread)))
    .slice(0, FRESH);
  for (const x of shortRuns)
    moment(
      x.at,
      `${x.kind}: "${clip(x.text, 110)}", ${often(x)}, a short run, not yet a pattern${seen(x, nowAt)}`
    );
  const fresh = browsed
    .flatMap((x) =>
      x.first && now - x.first.getTime() < 31 * DAY && !steady.includes(x) && !shortRuns.includes(x)
        ? [{ x, first: x.first }]
        : []
    )
    .sort((a, b) => b.x.minutes - a.x.minutes || b.x.at.getTime() - a.x.at.getTime())
    .slice(0, FRESH);
  for (const { x, first } of fresh)
    moment(
      first,
      `new this month, ${x.kind}: "${clip(x.text, 110)}", ${often(x)}${x.weeks === 1 ? ', within one week' : ''}`
    );

  // 4c. Topics that clear the bar, when this run has found them by now: their top lines.
  const strong = topics.filter((t) => isPattern(topicSpread(t)));
  if (strong.length) {
    const top = topicsAcrossKinds(strong, TOPIC_LINES);
    for (const line of topicsSummary(
      top.map((t) => ({ ...t, examples: [] })),
      nowAt,
      topics.reduce((sum, t) => sum + t.weight, 0)
    ).split('\n'))
      if (line.startsWith('- id ')) add('topics', line, 'context');
  }

  yield;
  // 5. The moments, newest first, each dated and tagged.
  for (const u of acrossWeeks(under, MOMENT_LINES))
    add('moments', `- ${when(u.at)}, ${u.text} ${nextMoment()}`);
  return lines;
}

/** Each person tag's kept lines, as the AI read them: the words a relation it reads must cite. */
export function heardOf(
  kept: readonly { text: string; who?: string; passage?: PassagePart }[]
): Record<string, HeardLine[]> {
  const out: Record<string, HeardLine[]> = {};
  for (const l of kept) {
    if (l.who && l.passage)
      (out[l.who] ??= []).push({
        words: l.passage.passage,
        speaker: l.passage.mine ? 'user' : 'contact'
      });
  }
  return out;
}

/**
 * The packs, from a fresh read of the fast sources. `topics` gives the topics from the completed topic stage. `now` is the run's clock: a list item's
 * due is said from it, as the prompt's today line is.
 */
export async function buildPacks(
  opts: { topics?: Topic[]; now?: Date; diagnostics?: RevealDiagnostics } = {}
): Promise<Packs> {
  const mem = await memory();
  const now = opts.now ?? new Date();
  // The reveal's gate keeps what may leave, with the rules as they are now; each call that sends
  // the packs seals them again on its own gate.
  const gate = await openGate('reveal');
  const access = (await mem.getSetting<AccessChoice>('access')) ?? {
    sources: {},
    folders: []
  };
  const t0 = performance.now();
  const choice: AccessChoice = {
    ...access,
    sources: Object.fromEntries(FAST_SOURCES.map((k) => [k, access.sources?.[k] !== false])),
    // A guarded folder macOS has not allowed is never read here, so this scan asks nothing.
    folders: await readableNow(access.folders ?? [])
  };
  const items = await runScanOffThread(choice, () => {}, {
    home: readHome() ?? NO_HOME,
    now: new Date()
  });
  const scanMs = performance.now() - t0;
  const t1 = performance.now();

  // The door's rules, as the scan uses them: what a never-store rule or a category left on
  // names never goes further, nor anything shaped like a secret.
  const rules = rulesFor('scan', await mem.guardrails());
  let heldIn = 0;
  // Each item is judged once: the profile below asks again of every item, and judging thousands
  // twice held the server's thread for 400 ms.
  const judged = new Map<RawItem, boolean>();
  const allowed = (i: RawItem) => {
    let ok = judged.get(i);
    if (ok === undefined) {
      ok = decide(i, rules).action !== 'drop' && !looksSecret(i.body ?? i.label);
      judged.set(i, ok);
    }
    return ok;
  };
  const keep = (i: RawItem) => {
    const ok = allowed(i);
    if (!ok) heldIn++;
    return ok;
  };
  // Thousands of items through the door's rules: the server's thread is given back as it goes.
  const moments: Moment[] = [];
  for (const i of items) {
    await breathe();
    if (!i.body || !i.at) {
      allowed(i);
      continue;
    }
    if (!keep(i)) continue;
    const m = momentOf({ ...i, at: i.at });
    // Each line's words and weeks, read here where the thread is given back, so `momentLines`
    // finds them ready.
    wordsOf(m);
    weekOf(m.at);
    if (m.first) weekOf(m.first);
    moments.push(m);
  }
  // Short tags for what a line stands for, so a truth can say what it is about by id.
  const cites = new Cites();
  const tagged = (tag: string) => (tag ? ` ${tag}` : '');
  const lines: (ScanLine & {
    passage?: PassagePart;
    who?: string;
    sampleKey?: string;
  })[] = [];
  const add = (pack: string, text: string, scope?: EvidenceLine['scope'], who?: string) =>
    lines.push({ pack, text, ...(scope ? { scope } : {}), ...(who ? { who } : {}) });
  /** A passage, judged as the gate judges it when it seals it; `who`, the person tag it is under. */
  const addPassage = (
    pack: string,
    r: SampledPassage,
    max: number,
    who?: string,
    aside?: string
  ) => {
    const { passage } = passageLine(aside ? { ...r, aside } : r, max);
    if (passage.mine || gate.passages)
      lines.push({
        pack,
        text: passageJudged(passage),
        sampleKey: r.sample_key,
        passage,
        ...(who ? { who } : {})
      });
  };
  // A message that is a list item's evidence says where the item stands now, in its head: no new
  // line leaves, a line already sent gains a few words about the user's own list. Each item gets a
  // tag, so a truth resting on it is about it by id.
  const openTags = new Set<string>();
  let listed: Promise<EvidenceItem[]> | null = null;
  const asidesFor = async (rows: PassageRow[]): Promise<Map<string, ItemAside>> => {
    listed ??= listedItems(now).catch(() => []);
    const asides = asidesOf(
      evidenceItems(
        await listed,
        rows.map((r) => r.id)
      ),
      now,
      (item) => cites.tag('L', [`item:${item}`]),
      new Set(rows.map((r) => r.id))
    );
    for (const a of asides.values()) if (a.open && a.tag) openTags.add(a.tag);
    return asides;
  };

  // 1 to 4: what the scan's moments show, built in plain code.
  const owners = ownersOf(items);
  for (const l of await momentLinesInTurns(moments, Date.now(), cites, opts.topics ?? [], owners))
    add(l.pack, l.text, l.scope);

  // Give quieter sources their own dated examples. A file or event must belong to this scan.
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  let example = 0;
  for (const source of ['files', 'calendar', 'mail'] as const) {
    if (!access.sources[source]) continue;
    if (source === 'calendar' && !gate.calendar) continue;
    if (source === 'files' && !access.deep?.documents) continue;
    if (source === 'mail' && !access.deep?.mail) continue;
    const items = (opts.topics ?? [])
      .filter((t) => t.sources.includes(source))
      .flatMap((t) => t.members);
    const selection = source === 'mail' ? { mail: true as const } : { items, source };
    for (const row of await samplePassages(
      mem.db,
      selection,
      4,
      tz,
      opts.diagnostics,
      'pack-source'
    ))
      addPassage('moments', row, 240, undefined, `one occasion [E${++example}]`);
  }

  // 5. Their people: how close each one is, measured, so the AI can say who matters rather than
  // count messages. One-to-one conversations only, on their own clock, each person once across
  // their chat apps, and one with no name kept under their handle, so the gate numbers them.
  // Each person is named as the reveal's gate names them.
  const speak = (name: string | undefined): string | undefined =>
    name ? gate.name(name) : undefined;
  const people = await closePeople(mem.db, tz, 8);
  // What each one is to the user: the AI reads it from their lines below, in any language
  // (`reveal/relations.ts`). The line gives what the relation slot holds, by the person's id
  // (`truth/relation.ts`: the user's own word, what a reveal read before, or that the People page
  // and what they told Uuli disagree).
  const cues = await unsettledRoles().catch(() => new Map<string, RoleDoubt>());
  const slot = await openRoles().catch(() => null);
  for (const p of people) {
    const pack = isPattern({ weeks: p.weeks, sources: 1 }) ? 'people' : 'moments';
    const label = speak(p.who) ?? 'a contact';
    const reply = p.reply === null ? 'unknown' : `${Math.round(p.reply)} minutes`;
    const held = p.persons.map((id) => slot?.of(id as SubjectId)).find((r) => r?.is || r?.unsure);
    const role =
      label === 'a contact' && held?.is && held.from !== 'reveal' ? `your ${held.is}` : label;
    opts.diagnostics?.record({
      step: 'person',
      subjects: opts.diagnostics.subjects(p.persons),
      nameSource: p.nameSource,
      matchedIds: p.persons.length,
      weeks: p.weeks,
      roleSource: held?.unsure ? 'unsettled' : (held?.from ?? 'none'),
      form:
        role === 'a contact'
          ? 'neutral'
          : /^contact [0-9]+/.test(role)
            ? 'number'
            : role.startsWith('your ')
              ? 'role'
              : 'name'
    });
    const cue = p.named ? cues.get(p.who.toLowerCase()) : undefined;
    const said = [
      held?.is
        ? held.from === 'reveal'
          ? `an earlier reveal tentatively read them as the user's "${held.is}"`
          : `the user said they are their "${held.is}"`
        : '',
      cueWords(held?.unsure || cue?.unsure ? { unsure: true } : undefined)
    ]
      .filter(Boolean)
      .join('; ');
    const tag = cites.tag('P', p.persons);
    const who = tag.replace(/[[\]]/g, '') || undefined;
    add(
      pack,
      `### ${role}${tagged(tag)}: in ${p.apps.join(' and ')}; ${p.share}% of every message the user sent anyone; they talked on ${p.days} of the last 90 days across ${p.weeks} distinct weeks; the user's first message of the day went here on ${p.firsts} days and the user's last on ${p.lasts}; the user's median reply ${reply}; ${p.night} messages late at night; ${p.mine} of ${p.n} written by the user${said ? `; ${said}` : ''}`,
      label !== 'a contact' && held?.from !== 'reveal' && !held?.unsure && !cue?.unsure
        ? 'subject'
        : 'context',
      who
    );
    const rows = await samplePassages(
      mem.db,
      { conversations: p.conversations },
      3,
      tz,
      opts.diagnostics,
      'pack-person'
    );
    const asides = await asidesFor(rows);
    for (const r of rows) addPassage(pack, directExample(r, p), 200, who, asides.get(r.id)?.aside);
  }

  // Group chats: who is in each and how it sounds, so family and close circles show themselves.
  const groups = await mem.db.query<{
    conversation: string;
    n: number;
    weeks: number;
    voices: string[];
  }>(
    `select conversation, count(*)::int as n, count(distinct date_trunc('week', at at time zone $1))::int as weeks, array_agg(distinct who) filter (where who is not null) as voices
     from passages where source = 'messages' and kind = 'message' and at >= now() - interval '90 days' and conversation is not null
     group by conversation having bool_and(title like app || ', in %') and count(distinct who) > 1 order by weeks desc, n desc, conversation limit 4`,
    [tz]
  );
  for (const [index, gch] of groups.rows.entries()) {
    const pack = isPattern({ weeks: gch.weeks, sources: 1 }) ? 'people' : 'moments';
    add(
      pack,
      `### Group chat [G${index + 1}] with ${gch.voices.map((v) => speak(v) ?? 'someone').join(', ')}: ${gch.n} messages across ${gch.weeks} distinct weeks in 90 days`,
      'context'
    );
    const rows = await samplePassages(
      mem.db,
      { conversations: [gch.conversation] },
      3,
      tz,
      opts.diagnostics,
      'pack-group'
    );
    const asides = await asidesFor(rows);
    for (const r of rows) addPassage(pack, r, 160, undefined, asides.get(r.id)?.aside);
  }

  // Photos: who they photograph, how much, since when, and who appears together. The names only,
  // never a relationship the user set. Mac only, with Full Disk Access; otherwise nothing.
  const photographed = (await readPeople().catch(() => [])).slice(0, 12);
  const byId = new Map(photographed.map((x) => [x.id, x.name]));
  for (const x of photographed) {
    const with_ = x.together
      .slice(0, 3)
      .flatMap((t) => (byId.get(t.id) ? [`${speak(byId.get(t.id))} (${t.photos})`] : []));
    add(
      'people',
      `- In their photos: ${speak(x.name)}, ${x.photos} photos from ${x.first?.slice(0, 4) ?? '?'} to ${x.last?.slice(0, 4) ?? '?'}${with_.length ? `, most often with ${with_.join(', ')}` : ''}`
    );
  }

  // The gate, with the rules as they are now.
  const seen = new Set<string>();
  const allowedLines = await gate.keep(lines);
  const kept = allowedLines.filter((line) => {
    if (!line.sampleKey) return true;
    if (seen.has(line.sampleKey)) return false;
    seen.add(line.sampleKey);
    return true;
  });
  const linesOf = (pack: string): EvidenceLine[] =>
    kept
      .filter((l) => l.pack === pack)
      .map(({ text, passage, scope, who }) => ({
        ...(who ? { person: who } : {}),
        text,
        ...(passage ? { passage } : {}),
        ...(scope ? { scope } : {})
      }));
  const size = (ls: BlockLine[]) => ls.reduce((n, l) => n + l.text.length, 0);
  const packs: Pack[] = (
    [
      {
        id: 'work',
        kind: 'pattern',
        // Who owns each repo (2026-12-08): a team's products once read as the person's own.
        angle:
          "Their projects, in their own words (commit subjects). Each repo says which account owns it where it is hosted: an organization's repo is work for that organization, never their own product or company, unless the evidence shows they own it"
      },
      {
        id: 'seasons',
        kind: 'pattern',
        angle: 'Month by month: what filled each month, and what has gone quiet since'
      },
      { id: 'night', kind: 'pattern', angle: 'After midnight, on nights across several weeks' },
      {
        id: 'steady',
        kind: 'pattern',
        angle: 'Steady: what they come back to across the most weeks, and the words that last'
      },
      {
        id: 'topics',
        kind: 'pattern',
        angle: 'Topics: what their pages, searches, documents, commits and prompts cluster into'
      },
      {
        id: 'people',
        kind: 'pattern',
        angle:
          'How often they talk, with example messages. The weeks measure contact with the person. Each quote describes only its own occasion.'
      },
      {
        id: 'asked',
        kind: 'moment',
        angle:
          'What they asked their AI across active weeks: each is one task, never their job or who they are'
      },
      {
        id: 'moments',
        kind: 'moment',
        angle:
          'Moments: dated, one sitting or a short run. A moment, never a habit; ask about it, or leave it out'
      }
    ] as const
  )
    .map((p) => {
      const ls = linesOf(p.id);
      return { ...p, lines: ls, chars: size(ls) };
    })
    .filter((p) => p.chars > 40);
  opts.diagnostics?.record({
    step: 'packs',
    topicsReady: opts.topics?.length ?? 0,
    topicLines: packs.find((p) => p.id === 'topics')?.lines.length ?? 0,
    linesByPack: Object.fromEntries(packs.map((p) => [p.id, p.lines.length])),
    messageExamples: packs.reduce(
      (n, p) => n + p.lines.filter((l) => l.passage?.message).length,
      0
    ),
    repeatedSamplesRemoved: allowedLines.length - kept.length,
    gateHeldLines: lines.length - allowedLines.length
  });
  const apps = (await mem.snapshot(['apps'])).flatMap((r) => (r.item ? [r.item] : []));
  for (const a of apps) {
    await breathe();
    allowed(a);
  }
  // Kept by the door's rules as now, and then by the gate, like every pack line.
  const profile = (
    await gate.keep(
      profileFrom(items.filter(keep), apps.filter(keep), gate.calendar, cites, owners)
        .split('\n')
        .map((text) => ({ text }))
    )
  ).map((l) => l.text);
  return {
    profile,
    packs,
    chars: size(profile.map((text) => ({ text }))) + packs.reduce((n, p) => n + p.chars, 0),
    withheld: joinWithheld(
      gate.withheld(),
      heldIn ? [{ category: 'your rules', count: heldIn }] : []
    ),
    ms: { scan: scanMs, build: performance.now() - t1 },
    scanned: items.length,
    cites: cites.ids,
    momentTags: momentOnlyTags(packs),
    openTags: [...openTags],
    heard: heardOf(kept)
  };
}
