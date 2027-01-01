// The stretch of time a Usage report covers. The page and the server read the same rules, so a
// choice the page offers is one the server takes. Pure: no fetch, no DOM.
import { addDays, dateWords, dayOf, daysBetween, isDay, type Day } from '@uuli/contract';

/** Shared by the page and the sidebar's popover. */
export const PERIODS = ['24h', '7d', '30d'] as const;
export type Period = (typeof PERIODS)[number];
/** The page also offers the whole time the ledger keeps. */
export const PAGE_PERIODS = [...PERIODS, '90d'] as const;
export type PagePeriod = (typeof PAGE_PERIODS)[number];
/** How many days the ledger keeps a request, so the most one report can cover. */
export const KEEP_DAYS = 90;

/** Whole calendar days on this computer's clock, both included. */
export interface DayRange {
  from: Day;
  to: Day;
}
export type Span = PagePeriod | DayRange;

export const shared = (span: Span) => PERIODS.find((p) => p === span);
export const spanKey = (span: Span) =>
  typeof span === 'string' ? span : span.from + '..' + span.to;
export const spanQuery = (span: Span) =>
  typeof span === 'string'
    ? 'period=' + span
    : 'period=custom&from=' + span.from + '&to=' + span.to;

/** How many calendar days, both ends included. Days are counted, never 24 hours. */
export const dayCount = ({ from, to }: DayRange) => daysBetween(from, to) + 1;

const LENGTH = { '7d': 7, '30d': 30, '90d': 90 } as const;
/** The calendar days a span covers. 24h has none: it is the last 24 elapsed hours. */
export function spanDays(span: Span, now: Date | number): DayRange | null {
  if (typeof span !== 'string') return span;
  if (span === '24h') return null;
  const to = dayOf(now);
  return { from: addDays(to, 1 - LENGTH[span]), to };
}

/** The first day that is still kept whole. Part of the day before it may be left. */
export const oldestDay = (today: Day) => addDays(today, 1 - KEEP_DAYS);

/** Why these days cannot be reported, in words for the person. Nothing when they can. */
export function rangeProblem(from: unknown, to: unknown, today: Day): string | undefined {
  if (!isDay(from) || !isDay(to)) return 'Choose a start day and an end day.';
  if (from > to) return 'The start day must not be after the end day.';
  if (to > today) return 'Choose days up to today.';
  if (to < oldestDay(today)) return `Uuli keeps ${KEEP_DAYS} days of requests. Choose later days.`;
  if (dayCount({ from, to }) > KEEP_DAYS) return `Choose ${KEEP_DAYS} days or fewer.`;
}

const WORDS = { '24h': '24 hours', '7d': '7 days', '30d': '30 days', '90d': '90 days' } as const;
/** "in the last 7 days", "on 3 Nov" or "from 1 Nov to 10 Nov". */
export function spanWords(span: Span, now = new Date()) {
  if (typeof span === 'string') return 'in the last ' + WORDS[span];
  const day = (d: Day) => dateWords(d, now);
  return span.from === span.to
    ? 'on ' + day(span.from)
    : 'from ' + day(span.from) + ' to ' + day(span.to);
}
/** "the previous 7 days": the same length, just before. */
export function previousWords(span: Span) {
  if (typeof span === 'string') return 'the previous ' + WORDS[span];
  const n = dayCount(span);
  return 'the previous ' + (n === 1 ? 'day' : n + ' days');
}
