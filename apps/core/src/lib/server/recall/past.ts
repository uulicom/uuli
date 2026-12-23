// The day or days gone by, as typed days: the AI's `read_day` call or a day a chat is pinned to,
// never words (docs/decisions/2026-12-09_the-ai-asks-for-a-day-by-its-date.md). Builds what is sent
// for them: the day hour by hour, its app time and its calendar, or for a day Uuli did not note,
// why, and what it keeps word for word from that date.
import { here } from '../words.ts';
import {
  addDays,
  dayOf,
  isDay,
  startOfDay,
  userDayBounds,
  userDayStart,
  WEEKDAYS,
  MONTHS,
  type Day
} from '@uuli/contract';
import type { Memory } from '@uuli/memory';
import { appTimeFor } from '../apptime/context.ts';
import { sayDay } from '../apptime/period.ts';
import { EXITS, type Gate } from '../gate/index.ts';
import type { PassagePart } from '../gate/types.ts';
import { dayContext, SLOT, type DayBlock, type DayDetail } from '../watch/context.ts';
import { collecting, watchState } from '../watch/state.ts';
import { maySend, passageLine } from './passages.ts';
import { cite, roomOf, type Fenced } from './prompt.ts';

/** The days asked for, oldest first, none after today. */
export interface PastDays {
  days: Day[];
  /** How to say them: "Friday, December 4 (yesterday)", "30 Nov to 2 Dec". */
  label: string;
  /** The part of one day asked for, first hour to the hour it ends before. */
  hours?: [number, number];
}

/** A local midnight, `n` days on. */
const plus = (d: Date, n: number): Date => {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
};
const midnight = (d: Date): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate());
/** The midnight that starts the calendar day `now` is on. */
const todayOf = (now: Date): Date => startOfDay(now);

/**
 * The day Your day holds for a day asked about: itself, except today before Your day has turned
 * (it keeps the small hours with the evening before), which is the day Your day shows now.
 */
const notedDay = (day: Day, now: Date): Day =>
  day === dayOf(now) ? dayOf(userDayStart(now)) : day;

/** The most days one read loads: a week. A longer stretch is app time's (`app_time`). */
export const PAST_SPAN_DAYS = 7;
/** The most passages kept from a day Uuli did not note. */
export const PAST_PASSAGES = 12;
/** The most characters of one of those passages. */
export const PAST_PASSAGE_CHARS = 280;

/** "Friday, December 4 (yesterday)". */
function sayOne(d: Date, now: Date): string {
  const back = Math.round((todayOf(now).getTime() - d.getTime()) / 86_400_000);
  const rel =
    back === 0 ? 'today' : back === 1 ? 'yesterday' : back < 7 ? `${back} days ago` : null;
  const year = d.getFullYear() !== now.getFullYear() ? `, ${d.getFullYear()}` : '';
  return `${WEEKDAYS[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()}${year}${rel ? ` (${rel})` : ''}`;
}

/** Whole days from `from` through `to`, oldest first, none after today; null past the cap. */
function span(from: Date, to: Date, now: Date): PastDays | null {
  const today = todayOf(now);
  const last = midnight(to) > today ? today : midnight(to);
  const days: Date[] = [];
  for (let d = midnight(from); d <= last; d = plus(d, 1)) days.push(d);
  if (!days.length || days.length > PAST_SPAN_DAYS) return null;
  return {
    days: days.map(dayOf),
    label:
      days.length === 1
        ? sayOne(days[0], now)
        : `${sayDay(days[0], now)} to ${sayDay(days.at(-1)!, now)}${midnight(to) >= today ? ' (so far)' : ''}`
  };
}

/**
 * The days from `from` through `to` (ISO days, `to` is `from` when left out), as the days recall
 * reads, or Uuli's own words for why they are none: not written YYYY-MM-DD, the first after the
 * last, a day after today (Uuli notes only days gone by and today), more than `PAST_SPAN_DAYS`
 * days, or `hours` that are not a part of one day. The AI gives the days (`read_day`); nothing
 * here reads words.
 */
export function pastDaysBetween(
  asked: { from: string; to?: string; hours?: [number, number] },
  now: Date
): PastDays | string {
  const last = asked.to ?? asked.from;
  if (!isDay(asked.from) || !isDay(last)) return 'Days are written like 2026-12-01.';
  if (asked.from > last) return 'from is after to.';
  if (last > dayOf(now))
    return 'read_day reads days gone by and today. For a day ahead, read_calendar has what is on.';
  const days = span(startOfDay(asked.from), startOfDay(last), now);
  if (!days) return `read_day reads at most ${PAST_SPAN_DAYS} days at a time.`;
  const h = asked.hours;
  if (!h) return days;
  if (days.days.length > 1) return 'hours are for one day only.';
  if (!(Number.isInteger(h[0]) && Number.isInteger(h[1]) && h[0] >= 0 && h[0] < h[1] && h[1] <= 24))
    return 'hours are a first hour and the hour it ends before, from 0 to 24, like [12, 17].';
  return { ...days, hours: [h[0], h[1]] };
}

/** One day, as the days recall reads: the day a chat is pinned to. */
export function pastDay(d: { day: Day; hours?: [number, number] }, now: Date): PastDays {
  return {
    days: [d.day],
    label: sayOne(startOfDay(d.day), now),
    ...(d.hours ? { hours: d.hours } : {})
  };
}

/** One line recall sends for the day. */
export interface PastLine {
  text: string;
  cite: string;
  /** The line as stored, when `text` names people as the gate names them. */
  whole?: string;
  at?: string;
  label?: string;
  /** An hour line's hour, so a cut can name the hours it left out. */
  hour?: number;
  handles?: string[];
  theirs?: Fenced[];
  /** A passage kept word for word, for the gate to fence. */
  passage?: PassagePart;
}

/** A context block's lines without their bullets or indents. */
const plain = (block: string) =>
  block
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => l.replace(/^\s*- /, '').trim());

/** How long a set of lines is, as the budget counts it: their words as if inline. */
const size = (lines: PastLine[]) => lines.reduce((n, l) => n + roomOf(l), 0);

const KIND_PLURAL: Record<string, string> = {
  message: 'messages',
  alert: 'chat alerts',
  page: 'pages',
  search: 'searches',
  doc: 'document passages',
  commit: 'commits',
  prompt: 'AI prompts',
  thought: 'saved thoughts'
};

/**
 * Why a day has no hours, in words the AI can pass on: before Uuli started noting, noting off or
 * on a breather now, or closed, off or on a breather then. Uuli keeps no record of past breathers,
 * so a day after the start with nothing in it says all three.
 */
async function whyNothing(mem: Memory, day: Day, now: Date): Promise<string> {
  const s = await watchState();
  const first = await mem.db.query<{ first: Date | string | null }>(
    `select min(at) as first from moments`
  );
  const started = s.started
    ? new Date(s.started)
    : first.rows[0]?.first
      ? new Date(first.rows[0].first)
      : null;
  const tell = 'Say this plainly, with what Uuli does have, never that it knows nothing.';
  if (!started) return `Uuli has not noted a day yet: noting the day was not on. ${tell}`;
  if (userDayBounds(day).to <= started)
    return `Uuli started noting the day on ${sayDay(started, now)}, after this day, so it has no hour by hour record of it. ${tell}`;
  if (day === notedDay(dayOf(now), now) && !collecting(s, now))
    return `Uuli noted nothing today: ${s.on ? 'it is on a breather' : 'noting the day is turned off'}. ${tell}`;
  return `Uuli noted nothing this day: it was closed, turned off or on a breather then. ${tell}`;
}

/**
 * The calendar on a day, from the calendar's passages, where this exit fences others' words or
 * carries calendar titles. A title is fenced: an invite where the gate carries calendar.
 */
async function calendarOn(mem: Memory, day: Day, gate: Gate): Promise<PastLine[]> {
  if (!gate.calendar && EXITS[gate.exit].theirs !== 'fence') return [];
  const { from, to } = userDayBounds(day);
  const r = await mem.db.query<{ id: string; text: string; at: Date | string }>(
    `select id, text, at from passages where source = 'calendar' and at >= $1 and at < $2
       order by at limit 20`,
    [from.toISOString(), to.toISOString()]
  );
  return r.rows.map((e) => {
    const at = new Date(e.at);
    const allDay = at.getHours() === 0 && at.getMinutes() === 0;
    const time = allDay
      ? 'all day'
      : `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
    const words = e.text.slice(0, 200);
    return {
      text: `Calendar, ${time}: ${SLOT}`,
      whole: `Calendar, ${time}: ${words}`,
      cite: cite('day'),
      at: at.toISOString(),
      theirs: [
        { who: null, words, quoted: false, ...(gate.calendar ? { invite: true as const } : {}) }
      ]
    };
  });
}

/**
 * What Uuli keeps word for word from days it did not note (pages read, searches, documents, AI
 * prompts, messages): how many of each kind, then up to `PAST_PASSAGES` in time order. With the
 * question's vector, the half nearest it in meaning come first, so "the article I read last week"
 * reaches that week's pages; the rest are the user's own and messages first. `theirs` false keeps
 * only the user's own words. `said` names the days: "that day", "23 Nov to 29 Nov".
 */
export async function keptFrom(
  mem: Memory,
  days: Day[],
  gate: Gate,
  theirs: boolean,
  opts: { said: string; near?: number[] | null; sampleSources?: boolean }
): Promise<PastLine[]> {
  if (!days.length) return [];
  const bounds = days.map((d) => userDayBounds(d));
  const from = new Date(Math.min(...bounds.map((b) => b.from.getTime())));
  const to = new Date(Math.max(...bounds.map((b) => b.to.getTime())));
  const near = opts.near ?? null;
  const r = await mem.db.query<{
    id: string;
    kind: string;
    title: string | null;
    text: string;
    at: Date | string;
    from_me: boolean | null;
    who: string | null;
    source: string;
    url: string | null;
    distance: number | null;
  }>(
    `select id, kind, title, text, at, from_me, who, source, url,
       ${near ? '(embedding <=> $3::vector)' : 'null'} as distance from passages
       where at >= $1 and at < $2 and source <> 'calendar' order by at limit 400`,
    [from.toISOString(), to.toISOString(), ...(near ? [JSON.stringify(near)] : [])]
  );
  // Only the days asked for: a span with a noted day in the middle skips that day.
  const rows = r.rows.filter((p) => {
    const t = new Date(p.at).getTime();
    return bounds.some((b) => t >= b.from.getTime() && t < b.to.getTime());
  });
  if (!rows.length) return [];
  const counts = new Map<string, number>();
  for (const p of rows) counts.set(p.kind, (counts.get(p.kind) ?? 0) + 1);
  const lines: PastLine[] = [
    {
      text: `What Uuli keeps word for word from ${opts.said}: ${[...counts]
        .sort((a, b) => b[1] - a[1])
        .map(([k, n]) => `${n} ${n === 1 ? k : (KIND_PLURAL[k] ?? k)}`)
        .join(
          ', '
        )}. These come from the ${here.computer}'s own history and files, not from noting the day.`,
      cite: cite('day')
    }
  ];
  const first = (p: (typeof rows)[number]) =>
    p.from_me === true || p.kind === 'thought' ? 0 : p.kind === 'message' ? 1 : 2;
  const sendable = rows.filter((p) => maySend(p, gate, theirs)).map((p, i) => ({ p, i }));
  const byMeaning = near
    ? sendable
        .filter((x) => x.p.distance !== null)
        .sort((a, b) => Number(a.p.distance) - Number(b.p.distance))
        .slice(0, Math.ceil(PAST_PASSAGES / 2))
    : [];
  const taken = new Set(byMeaning.map((x) => x.i));
  const byOrder = sendable
    .filter((x) => !taken.has(x.i))
    .sort((a, b) => first(a.p) - first(b.p) || a.i - b.i);
  // A sample of a whole day gives each source a turn before a busy source repeats.
  if (opts.sampleSources) {
    const counts = new Map<string, number>();
    const positions = new Map(
      byOrder.map(({ p, i }) => {
        const key = p.source + ':' + p.kind;
        const position = counts.get(key) ?? 0;
        counts.set(key, position + 1);
        return [i, position];
      })
    );
    byOrder.sort((a, b) => positions.get(a.i)! - positions.get(b.i)!);
  }
  const picked = [...byMeaning, ...byOrder].slice(0, PAST_PASSAGES).sort((a, b) => a.i - b.i);
  for (const { p } of picked)
    lines.push(passageLine({ ...p, at: new Date(p.at) }, PAST_PASSAGE_CHARS));
  return lines;
}

/** App time for the days, as lines, or none when it has nothing to add. */
async function appTimeLines(
  past: PastDays,
  gate: Gate,
  now: Date,
  order: boolean,
  noted: boolean
): Promise<PastLine[]> {
  const from = startOfDay(past.days[0]);
  const end = startOfDay(addDays(past.days.at(-1)!, 1));
  const text = await appTimeFor(
    { from, to: end > now ? now : end, label: past.days.length === 1 ? 'that day' : 'those days' },
    gate,
    now,
    { order }
  ).catch((e: unknown) => {
    console.error('uuli: app time for a past day failed', e);
    return '';
  });
  // "None" adds only where Uuli noted nothing: its coverage line says from when it has app time.
  if (!text || (noted && /\n- None\./.test(text))) return [];
  return plain(text).map((t) => ({ text: t, cite: cite('apps') }));
}

/** A day block's hours as lines, each with its hour and the others' words it carries. */
const hourLines = (block: DayBlock, prefix = ''): PastLine[] =>
  block.hours.map((h) => ({
    text: `${prefix}${h.text}`,
    cite: cite('day'),
    hour: h.hour,
    ...(h.theirs.length ? { theirs: h.theirs } : {})
  }));

/**
 * What recall sends for the days a question asks about, within `budget` characters: for one day,
 * a line for the whole day, its app time, its calendar and the day hour by hour (each hour cut
 * shorter when the whole does not fit); for several, a line each, app time across them, then each
 * day's hours in brief while a whole day fits. A day Uuli did not note says why, with its app
 * time, its calendar and what Uuli keeps from that date. The day's own words go as `withText` and
 * the gate say; kept passages carry others' words with `theirs`.
 */
export async function pastLines(
  mem: Memory,
  past: PastDays,
  opts: {
    gate: Gate;
    now: Date;
    /** The app order hour by hour, beside the day's own hours; false when left out. */
    order?: boolean;
    withText: boolean;
    theirs: boolean;
    /** False when the question asks about apps: its app time comes on its own. */
    apps?: boolean;
    budget: number;
    /** The question's vector: what Uuli keeps from days it did not note comes nearest first. */
    near?: number[] | null;
  }
): Promise<PastLine[]> {
  const { gate, now } = opts;
  const order = opts.order ?? false;
  // The gate judges a line once, so reading a day again shorter counts nothing twice.
  const read = (day: Day, detail: DayDetail, hours?: [number, number]) =>
    dayContext(
      gate,
      { day: notedDay(day, now), detail, ...(hours ? { hours } : {}) },
      opts.withText,
      now
    );

  if (past.days.length === 1) {
    const day = notedDay(past.days[0], now);
    let block = await read(day, 'full', past.hours);
    // The day's own moments carry its events; else the calendar's passages stand in.
    const calendar = block.events ? [] : await calendarOn(mem, day, gate);
    const apps =
      opts.apps === false ? [] : await appTimeLines(past, gate, now, order, block.moments > 0);
    if (!block.moments)
      return [
        { text: `Their day, ${past.label}: ${await whyNothing(mem, day, now)}`, cite: cite('day') },
        ...apps,
        ...calendar,
        ...(await keptFrom(mem, [day], gate, opts.theirs, { said: 'that day', near: opts.near }))
      ];
    const fixed: PastLine[] = [
      { text: `Their day, ${past.label}, as Uuli noted it hour by hour:`, cite: cite('day') },
      ...(block.summary ? [{ text: `The whole day: ${block.summary}`, cite: cite('day') }] : []),
      ...apps,
      ...calendar
    ];
    // The richest hours that fit what is left of the budget.
    for (const detail of ['short', 'tight', 'brief'] as const) {
      if (size([...fixed, ...hourLines(block)]) <= opts.budget) break;
      block = await read(day, detail, past.hours);
    }
    return [...fixed, ...hourLines(block)];
  }

  // Several days: a line for each, app time across them, then each day's hours in brief while a
  // whole day fits, then what Uuli keeps word for word from the days it did not note, so a week
  // it did not note still has the pages, searches and messages of that week.
  const blocks: DayBlock[] = [];
  for (const day of past.days) blocks.push(await read(day, 'brief'));
  const lines: PastLine[] = [
    { text: `Their days, ${past.label}, as Uuli noted them:`, cite: cite('day') }
  ];
  for (const [i, day] of past.days.entries())
    lines.push({
      text: `${sayDay(startOfDay(day), now)}: ${blocks[i].summary ?? (await whyNothing(mem, day, now))}`,
      cite: cite('day')
    });
  if (opts.apps !== false)
    lines.push(
      ...(await appTimeLines(
        past,
        gate,
        now,
        order,
        blocks.some((b) => b.moments > 0)
      ))
    );
  for (const [i, day] of past.days.entries()) {
    const hours = hourLines(blocks[i], `${sayDay(startOfDay(day), now)}, `);
    if (size(lines) + size(hours) > opts.budget) break;
    lines.push(...hours);
  }
  const unnoted = past.days.filter((_, i) => !blocks[i].moments);
  const said =
    unnoted.length === past.days.length
      ? past.label
      : `the days it did not note (${unnoted.map((d) => sayDay(startOfDay(d), now)).join(', ')})`;
  lines.push(...(await keptFrom(mem, unnoted, gate, opts.theirs, { said, near: opts.near })));
  return lines;
}
