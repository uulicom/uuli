// What the user seems to care about, from plain rules over signals Uuli already keeps: how they
// answer people, who they keep in touch with, when they stop working, where their time goes. Each
// care has plain evidence and a 0 to 100 score. Pure functions, each rule tested on its own.
import { here } from '../words.ts';
import { createHash } from 'node:crypto';
import { dayOf, daysBetween, HOUR_MS, weekdayOf } from '@uuli/contract';

/** The parts of a good day a care belongs to. */
export const AREAS = ['people', 'work', 'joys', 'time', 'standards', 'limits'] as const;
export type Area = (typeof AREAS)[number];

export interface InferredCare {
  id: string;
  area: Area;
  /** One plain sentence, from the user's side: "You answer Sam within minutes". */
  statement: string;
  /** What Uuli asks while it is not sure (a score of 50 to 84). */
  question: string;
  /** The person it is about, as the messages name them. */
  who?: string;
  evidence: string[];
  score: number;
  /** Days between nudges Uuli suggests, when the care is something done again and again. */
  every?: number;
  /** When the messages last showed it done (staying in touch: the last message either way). */
  seen?: string;
}

/** One message, as the log keeps it after its text is taken out. */
export interface MsgSignal {
  at: number;
  conversation: string;
  fromMe: boolean;
  group: boolean;
  /** Who the other person is, as the app or Contacts names them. */
  name?: string;
}

export const MIN = 60_000;
/** Relationships from the People page that mean family; 'household' is someone they live with. */
const FAMILY = new Set(['partner', 'child', 'parent', 'sibling', 'family', 'household']);
/** People they live with: "staying in touch" is never a question about them. */
const AT_HOME = new Set(['partner', 'household']);

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(n)));
const short = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 12);
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor((s.length - 1) / 2)] : 0;
};
/** "4 min", "2 hours", "3 weeks". */
export function sayMinutes(m: number): string {
  if (m < 1.5) return 'a minute';
  if (m < 90) return `${Math.round(m)} min`;
  const h = Math.round(m / 60);
  return `${h} hour${h === 1 ? '' : 's'}`;
}
const sayWeeks = (days: number) => {
  const w = Math.max(1, Math.round(days / 7));
  return w === 1 ? 'a week' : `${w} weeks`;
};

/**
 * Cares about people from one-to-one conversations (about 90 days): answering someone quickly and
 * often, and staying in touch over weeks (never with a partner or someone they live with).
 * `relation`: the People page's relationship for a name, or 'household' when their messages show a
 * shared home.
 */
export function peopleCares(
  msgs: MsgSignal[],
  now: number,
  relation: (name: string) => string | undefined = () => undefined
): InferredCare[] {
  const byConv = new Map<string, MsgSignal[]>();
  for (const m of msgs) {
    if (m.group || !m.conversation) continue;
    const list = byConv.get(m.conversation);
    if (list) list.push(m);
    else byConv.set(m.conversation, [m]);
  }
  const quick: (InferredCare & { n: number })[] = [];
  const touch: (InferredCare & { n: number })[] = [];
  for (const [conv, list] of byConv) {
    list.sort((a, b) => a.at - b.at);
    const names = list.filter((m) => !m.fromMe && m.name).map((m) => m.name!);
    const name = names.length ? names[names.length - 1] : list.find((m) => m.name)?.name;
    // A conversation with no name to show is someone Contacts does not know: not a care to name.
    if (!name || /^[+\d\s()-]+$/.test(name) || /@/.test(name)) continue;
    const rel = relation(name);
    const family = !!rel && FAMILY.has(rel);

    // How fast they answer: the first message they send after a run of the other person's.
    const waits: number[] = [];
    for (let i = 1; i < list.length; i++) {
      const m = list[i];
      const prev = list[i - 1];
      if (m.fromMe && !prev.fromMe && m.at - prev.at <= 12 * HOUR_MS) waits.push(m.at - prev.at);
    }
    const typical = median(waits) / MIN;
    if (waits.length >= 6 && typical <= 20) {
      const score = clamp(
        40 + Math.min(30, waits.length * 2) + (typical <= 5 ? 10 : 0) + (family ? 15 : 0),
        0,
        95
      );
      quick.push({
        id: `people:quick:${short(conv)}`,
        area: 'people',
        statement: family ? `${name} comes first` : `You answer ${name} within minutes`,
        question: `Should messages from ${name} always reach you, even when Uuli keeps other things quiet?`,
        who: name,
        evidence: [
          `You answered ${waits.length} of ${name}'s messages, usually within ${sayMinutes(typical)}.`,
          ...(rel && rel !== 'household' ? [`You told Uuli ${name} is your ${rel}.`] : [])
        ],
        score,
        n: waits.length
      });
    }

    // Staying in touch: talking on several local calendar days, spread over weeks.
    const days = [...new Set(list.map((m) => dayOf(m.at)))].sort();
    const last = days[days.length - 1];
    const span = daysBetween(days[0], last);
    if (days.length >= 4 && span >= 21 && !(rel && AT_HOME.has(rel))) {
      const gaps = days.slice(1).map((d, i) => daysBetween(days[i], d));
      const every = Math.max(1, median(gaps));
      const since = daysBetween(last, dayOf(now));
      const due = since >= Math.max(14, every * 1.5);
      const often = every <= 3 ? 'every few days' : `every ${sayWeeks(every).replace(/^a /, '')}`;
      touch.push({
        id: `people:touch:${short(conv)}`,
        area: 'people',
        statement: `You stay in touch with ${name}`,
        // Uuli has no nudge for a quiet friendship, so the question offers none.
        question: `${
          due
            ? `It's been ${sayWeeks(since)} since you and ${name} talked.`
            : `You and ${name} talk ${often}.`
        } Does staying in touch with ${name} matter to you?`,
        who: name,
        evidence: [
          `You talked on ${days.length} days over the last ${sayWeeks(span)}.`,
          `Last talked ${since === 0 ? 'today' : since === 1 ? 'yesterday' : `${since} days ago`}.`
        ],
        score: clamp(48 + Math.min(24, days.length * 2) + (family ? 10 : 0), 0, 84),
        // "A while", as the question means it: the same gap that makes it due above.
        every: Math.ceil(Math.max(14, every * 1.5)),
        seen: new Date(list[list.length - 1].at).toISOString(),
        n: days.length
      });
    }
  }
  const top = <T extends { n: number; score: number }>(xs: T[], k: number) =>
    xs.sort((a, b) => b.score - a.score || b.n - a.n).slice(0, k);
  const strip = ({ n: _n, ...c }: InferredCare & { n: number }): InferredCare => c;
  return [...top(quick, 6), ...top(touch, 6)].map(strip);
}

/** A stretch in an app, already cut to time in use. */
export interface UseSpan {
  /** The kind of app: editor, terminal, chat... (`appKind`). */
  kind: string;
  start: number;
  end: number;
}

/** Kinds of app that are work, for when evenings and weekends are free of it. */
const WORK_KINDS = new Set([
  'editor',
  'terminal',
  'developer tool',
  'office',
  'design and media',
  'notes and docs',
  'mail',
  'planning'
]);

/** Cares about time from about four weeks of app use: work-free evenings after 5:30, weekends. */
export function timeCares(spans: UseSpan[], from: number, now: number): InferredCare[] {
  const out: InferredCare[] = [];
  // Minutes in use and in work apps after 5:30 pm, per local day.
  const days = new Map<string, { weekday: number; total: number; evening: number; work: number }>();
  for (const s of spans) {
    if (s.end <= from || s.start >= now) continue;
    // A stretch over midnight counts on the calendar day it started; stretches are minutes long.
    const d = new Date(s.start);
    const key = dayOf(d);
    const day = days.get(key) ?? { weekday: weekdayOf(key), total: 0, evening: 0, work: 0 };
    const mins = (Math.min(s.end, now) - Math.max(s.start, from)) / MIN;
    day.total += mins;
    if (WORK_KINDS.has(s.kind)) {
      day.work += mins;
      const cut = new Date(d);
      cut.setHours(17, 30, 0, 0);
      const after = (Math.min(s.end, now) - Math.max(s.start, cut.getTime())) / MIN;
      if (after > 0) day.evening += after;
    }
    days.set(key, day);
  }
  const weekdays = [...days.values()].filter(
    (d) => d.weekday >= 1 && d.weekday <= 5 && d.total >= 60
  );
  if (weekdays.length >= 8) {
    const quiet = weekdays.filter((d) => d.evening < 10).length;
    const frac = quiet / weekdays.length;
    if (frac >= 0.7)
      out.push({
        id: 'time:evenings',
        area: 'time',
        statement: 'Evenings after 5:30 are yours',
        question: 'Are evenings after 5:30 for you and your people, not work?',
        evidence: [`No work apps after 5:30 on ${quiet} of the last ${weekdays.length} weekdays.`],
        score: clamp(30 + 50 * frac + Math.min(10, weekdays.length / 2), 0, 90)
      });
  }
  const weekends = [...days.values()].filter((d) => d.weekday === 0 || d.weekday === 6);
  // A weekend day with no use counts as free only if the Mac was used that week (not a trip away).
  const used = weekends.filter((d) => d.total >= 15);
  if (used.length >= 3) {
    const free = used.filter((d) => d.work < 20).length;
    const frac = free / used.length;
    if (frac >= 0.7)
      out.push({
        id: 'time:weekends',
        area: 'time',
        statement: 'Weekends are yours',
        question: 'Should work wait until Monday?',
        evidence: [
          `Under 20 minutes of work apps on ${free} of ${used.length} weekend days you used the ${here.computer}.`
        ],
        score: clamp(30 + 45 * frac + Math.min(10, used.length * 2), 0, 88)
      });
  }
  return out;
}

/** A topic Uuli formed from pages, searches, documents and commits. */
export interface TopicSignal {
  id: string;
  label: string;
  bucket: string | null;
  weight: number;
}

const WORK_BUCKETS = new Set(['work', 'projects']);
const JOY_BUCKETS = new Set(['creative', 'making', 'play', 'learning']);

/** Whether a topic has a name: the AI named it, rather than a list of its keywords. */
export function isNamed(label: string): boolean {
  const t = label.trim();
  return t.length > 0 && !/,\s/.test(t);
}

/** Cares about work and joys, from the strongest topics in each kind of bucket. */
export function topicCares(topics: TopicSignal[]): InferredCare[] {
  // Only a topic with a name a person would say (2026-12-05): one still called by its keywords
  // ("altitude, github, claude") is never asked about. @joshxpierce: unrelated words, asked as a question.
  const sorted = [...topics].filter((t) => isNamed(t.label)).sort((a, b) => b.weight - a.weight);
  const work = sorted.filter((t) => t.bucket && WORK_BUCKETS.has(t.bucket)).slice(0, 2);
  const joys = sorted.filter((t) => t.bucket && JOY_BUCKETS.has(t.bucket)).slice(0, 2);
  return [
    ...work.map((t, i): InferredCare => ({
      id: `work:topic:${t.id}`,
      area: 'work',
      statement: `${t.label} is a big part of your work right now`,
      question: `Is ${t.label} a priority right now?`,
      evidence: [
        i === 0
          ? `Your strongest work topic, from your pages, documents and commits.`
          : `One of your strongest work topics.`
      ],
      score: i === 0 ? 62 : 55
    })),
    ...joys.map((t, i): InferredCare => ({
      id: `joys:topic:${t.id}`,
      area: 'joys',
      statement: `You make time for ${t.label}`,
      question: `Is ${t.label} something you want more time for?`,
      evidence: [
        i === 0
          ? `Your strongest topic outside work.`
          : `One of your strongest topics outside work.`
      ],
      score: i === 0 ? 58 : 52
    }))
  ];
}

/** Which area something the user typed belongs to, from its words. */
export function areaOf(text: string): Area {
  const t = text.toLowerCase();
  if (/\b(never|don'?t|do not|without asking|always ask|no one|nobody)\b/.test(t)) return 'limits';
  if (
    /\b(evening|evenings|weekend|weekends|morning|mornings|night|nights|after \d|before \d|time off|holiday|vacation)\b/.test(
      t
    )
  )
    return 'time';
  if (
    /\b(family|partner|wife|husband|kids?|son|daughter|mum|mom|dad|mother|father|brother|sister|friends?|grandma|grandpa)\b/.test(
      t
    )
  )
    return 'people';
  if (/\b(work|ship|launch|client|clients|project|team|deadline|career|business|company)\b/.test(t))
    return 'work';
  // Stems, so "climbing", "gardening" and "photography" count; "I run a studio" is no joy.
  if (
    /\b(love|hobb|enjoy|fun\b|play|music|bak(e|ing)|(?<!\b(i|we|you|they|she|he) )run|climb|read|garden|photo|cook|travel|game|paint|draw|hik|surf|ski|yoga|sing)/.test(
      t
    )
  )
    return 'joys';
  return 'standards';
}
