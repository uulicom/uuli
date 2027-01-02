// What the person paid for an AI plan, beside what its login folder's work on the same days would
// cost at API prices. Pure: no fetch, no clock, no prices. The estimate comes from outside as an
// `ApiEstimate`. docs/decisions/2027-01-01_subscription-value.md
import { parseDate } from '@internationalized/date';
import { addDays, dateWords, daysBetween, isDay, startOfDay, type Day } from '@uuli/contract';
import { formatCompactTokens as compact } from '../ui/format.ts';
import { gaps, priceable, priceableTokens, type Costs } from './cost.ts';
import { dayCount, KEEP_DAYS, oldestDay, type DayRange } from './span.ts';

/** The AIs sold as a plan. Local models and ACP agents have none Uuli knows of. */
export const PLANNED = ['claude', 'codex', 'grok', 'agy'] as const;
export type Planned = (typeof PLANNED)[number];

/** One payment: what it cost, and its first and last day. */
export interface FeeDraft extends DayRange {
  id?: string;
  account: string;
  usd: number;
}
export type SavedFee = FeeDraft & { id: string };
export interface FeeAccount {
  id: string;
  label: string;
  cli: Planned;
  provider: string;
}

/** What some requests would cost at API prices, as the one pricing engine says it. */
export interface ApiEstimate {
  /** Requests that could have an API price. Leave out models that ran on this computer. */
  requests: number;
  /** Requests with a price. */
  priced: number;
  /** Priced requests with some tokens left out, because their price is not known. */
  partial: number;
  /** US dollars. Both ends are the same unless the ledger leaves the price between two. */
  low: number;
  high: number;
  /** Why requests, or some of their tokens, are not in the amounts, with how many requests. */
  left: { text: string; requests: number }[];
  /**
   * `reported` is every token those requests reported. `unsure` of them may count earlier turns
   * again, so the real number may be lower.
   */
  tokens: { priced: number; reported: number; unsure: number };
}

/** One account's costs as the card needs them. Models on this computer have no price to miss. */
export const fromCosts = (c: Costs): ApiEstimate => ({
  requests: priceable(c),
  priced: c.priced,
  partial: c.partial,
  low: c.low,
  high: c.high,
  left: gaps(c)
    .filter((gap) => gap.why !== 'local')
    .map(({ text, requests }) => ({ text, requests })),
  tokens: { priced: c.pricedTokens, reported: priceableTokens(c), unsure: c.unsureTokens }
});

/**
 * Why some days of a period are not compared. `new`: no day of it is over yet. `limit`, `expired`:
 * the ledger no longer keeps some or all of it. `start`, `unrecorded`: the ledger began later.
 */
export type Gap = 'new' | 'limit' | 'expired' | 'start' | 'unrecorded';
export interface Coverage {
  /** Days in the whole billing period. */
  total: number;
  /** The whole days that can be compared. Both the fee and the estimate use exactly these. */
  days: DayRange | null;
  gap: Gap | null;
  /** The period has days still to come, today included. */
  running: boolean;
}

/**
 * The days of a period the ledger can answer for. Only whole days count: today is not over, and
 * the day of the first record may have started before it.
 */
export function coverage(period: DayRange, today: Day, firstRecord: Day | null): Coverage {
  const total = dayCount(period);
  const running = period.to >= today;
  const none = (gap: Gap): Coverage => ({ total, days: null, gap, running });
  const to = running ? addDays(today, -1) : period.to;
  if (to < period.from) return none('new');
  const kept = oldestDay(today);
  if (to < kept) return none('expired');
  const recorded = firstRecord && addDays(firstRecord, 1);
  if (!recorded || to < recorded) return none('unrecorded');
  const from = [period.from, kept, recorded].reduce((a, b) => (a > b ? a : b));
  const gap = from === period.from ? null : from === kept ? 'limit' : 'start';
  return { total, days: { from, to }, gap, running };
}

/** One fee with everything needed to show it. */
export interface FeeValue extends SavedFee, Omit<FeeAccount, 'id'> {
  connected: boolean;
  coverage: Coverage;
  /** Two accounts have one name in the ledger, so neither's requests can be told apart. */
  shared: boolean;
  /** It came from an export, and its login was never connected here, so it has no requests here. */
  restored: boolean;
  /** The day Uuli found it could not read some past logins, when these days could be theirs. */
  unread: Day | null;
  /** For `coverage.days` only. Null when there is nothing to ask for, or nothing to ask yet. */
  estimate: ApiEstimate | null;
}
export interface SubscriptionReport {
  today: Day;
  accounts: FeeAccount[];
  fees: FeeValue[];
}
/** Newest period first. */
export const byPeriod = (a: FeeValue, b: FeeValue) =>
  b.to.localeCompare(a.to) || a.label.localeCompare(b.label) || a.id.localeCompare(b.id);

/** The part of the fee that pays for the compared days: the same amount for every day. */
export const feeShare = ({ usd, coverage: { days, total } }: FeeValue) =>
  days ? (usd * dayCount(days)) / total : null;

/** Whether an estimate leaves requests or tokens out, so the full figure would be higher. */
const incomplete = (e: ApiEstimate) => e.priced < e.requests || e.partial > 0;

export interface Comparison {
  /** The fee for the compared days, and the estimate for the same days divided by it. */
  paid: number;
  low: number;
  high: number;
  /** Some requests have no price, so only the low end is known, and as a floor. */
  atLeast: boolean;
}
/** The estimate as a multiple of the fee for the same days, or null when that is not known. */
export function compare(v: FeeValue): Comparison | null {
  const paid = feeShare(v);
  if (v.shared || !paid || !v.estimate?.priced) return null;
  const { low, high } = v.estimate;
  return { paid, low: low / paid, high: high / paid, atLeast: incomplete(v.estimate) };
}

const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
/** "$20.00". An amount too small to show is never shown as nothing. */
export const usdWords = (usd: number) =>
  usd > 0 && usd < 0.01 ? 'under $0.01' : dollars.format(usd);

// A floor is rounded down, so "at least" stays true.
function times(n: number, floor: boolean) {
  const unit = n >= 100 ? 1 : n >= 1 ? 10 : 100;
  const shown = (floor ? Math.floor(n * unit + 1e-9) : Math.round(n * unit)) / unit;
  return shown ? shown.toLocaleString('en-US') + '×' : null;
}

/** "3.7×", "3.1× to 3.7×" or "At least 3.1×". */
export function multipleWords(v: FeeValue): string {
  const c = compare(v);
  if (!c) return 'Not known';
  const low = times(c.low, c.atLeast);
  if (c.atLeast) return low ? 'At least ' + low : 'Not known';
  const high = times(c.high, false);
  if (!high) return 'Under 0.01×';
  return !low || low === high ? high : low + ' to ' + high;
}

/** The same days at API prices. */
export function estimateWords({ shared, estimate: e }: FeeValue): string {
  if (shared || !e) return 'Not known';
  if (!e.requests) return 'No requests';
  if (!e.priced) return 'Not known';
  if (incomplete(e)) {
    // Rounded down to the cent, like the multiple, so "at least" stays true.
    const floor = Math.floor(e.low * 100 + 1e-9) / 100;
    return floor ? 'At least ' + usdWords(floor) : 'Not known';
  }
  const [low, high] = [usdWords(e.low), usdWords(e.high)];
  return low === high ? low : low + ' to ' + high;
}

/** A day in words. The report's own day decides which dates carry a year. */
const on = (day: Day, today: Day) => dateWords(day, startOfDay(today));
const plural = (n: number, one: string) =>
  n.toLocaleString('en-US') + ' ' + one + (n === 1 ? '' : 's');

/** Which days the comparison covers: "All 30 days" or "20 of 31 days". */
export function daysWords({ coverage: { days, total } }: FeeValue): string {
  const n = days ? dayCount(days) : 0;
  if (n === total) return total === 1 ? 'The whole day' : `All ${total} days`;
  return `${n} of ${plural(total, 'day')}`;
}

/**
 * Whose work a figure covers. The ledger knows a login by its folder name, so nothing in it shows
 * that someone signed in to another account there. Always in view, since it can change the answer.
 */
export const WHOSE_WORK =
  'Counted by login folder. Another account that used the same folder or folder name may be included.';

/** How every comparison is made, behind the card's info icon. */
export const HOW_IT_WORKS = [
  'Only whole days count, so today is left out. Your fee is cut to the same days.',
  `Uuli keeps ${KEEP_DAYS} days of requests and counts only work sent through Uuli.`,
  '“At least” means some requests or tokens have no price.',
  'API prices are standard prices for the same tokens. This is not money saved or lost.',
  'Uuli can’t see which account was signed in to a login folder.'
] as const;

/** How many requests the estimate is about, and how many of them it could not price. */
export function requestWords({ requests, priced }: ApiEstimate): string {
  const all = plural(requests, 'request');
  if (priced >= requests) return all;
  if (!priced) return all + (requests === 1 ? ', not priced' : ', none priced');
  return `${all}, ${(requests - priced).toLocaleString('en-US')} not priced`;
}

/** Why a fee has no comparison, or what to do about it. Always in view. */
export function notice(v: FeeValue, today: Day): string | null {
  const { days, gap } = v.coverage;
  if (v.restored && days)
    return 'This restored fee has no matching login here. Choose Change to pick its account, or connect it first.';
  if (v.shared) return 'Two logins share a folder name, so Uuli can’t tell their requests apart.';
  if (gap === 'new') return 'The comparison starts once the first day is over.';
  if (gap === 'expired') return `Too old to compare. Uuli keeps ${KEEP_DAYS} days of requests.`;
  if (gap === 'unrecorded') return 'Uuli has no whole day of records from this period.';
  if (v.unread)
    return `Uuli couldn’t read some past logins on ${on(v.unread, today)}, so it can’t compare this period. One that starts later can be compared.`;
  return days && !v.estimate ? 'No API price estimate for these days yet.' : null;
}

/** What a comparison leaves out and why, behind the fee's own info icon. */
export function gapLines(v: FeeValue, today: Day): string[] {
  const { days, gap } = v.coverage;
  // With nothing compared, `notice` has the reason.
  if (!days || v.restored || v.shared || !v.estimate) return [];
  const { left, tokens } = v.estimate;
  const first = on(days.from, today);
  return [
    gap === 'limit' &&
      `Days before ${first} are left out, because Uuli keeps ${KEEP_DAYS} days of requests.`,
    gap === 'start' && `Days before ${first} are left out, because Uuli’s records start later.`,
    ...left.map(({ text, requests }) => `${text} (${plural(requests, 'request')}).`),
    tokens.priced < tokens.reported &&
      `${compact(tokens.priced)} of ${tokens.unsure ? 'up to ' : ''}${compact(tokens.reported)} reported tokens are priced.`
  ].filter((line) => line !== false);
}

export const CADENCES = { month: 'Monthly', year: 'Yearly' } as const;
export type Cadence = keyof typeof CADENCES;

/** The last day of a month or a year that starts on this day: the day before the next one. */
export function lastDay(from: Day, every: Cadence): Day {
  const next = parseDate(from).add(every === 'month' ? { months: 1 } : { years: 1 });
  return next.subtract({ days: 1 }).toString() as Day;
}
/** Monthly or yearly when the dates are exactly that, else null for other dates. */
export const cadenceOf = ({ from, to }: DayRange): Cadence | null =>
  lastDay(from, 'month') === to ? 'month' : lastDay(from, 'year') === to ? 'year' : null;

/** The period after this one, at the same length and price, for the person to check and save. */
export function nextPeriod({ account, usd, from, to }: FeeDraft): FeeDraft {
  const start = addDays(to, 1);
  const every = cadenceOf({ from, to });
  const end = every ? lastDay(start, every) : addDays(start, daysBetween(from, to));
  return { account, usd, from: start, to: end };
}

export const spanText = ({ from, to }: DayRange, today: Day) =>
  from === to ? on(from, today) : on(from, today) + ' to ' + on(to, today);

export const MAX_USD = 100_000;
const MAX_AGE_DAYS = 3 * 366;
export const earliestFeeDay = (today: Day) => addDays(today, -MAX_AGE_DAYS);

/** Only complete calendar selections can reach the coverage preview. */
export function feeDates(
  from: string,
  to: string,
  billed: Cadence | 'other',
  today: Day
): DayRange | null {
  if (!isDay(from) || from < earliestFeeDay(today) || from > today) return null;
  const end = billed === 'other' ? to : lastDay(from, billed);
  return isDay(end) && end >= from && daysBetween(from, end) < 366 ? { from, to: end } : null;
}
/** Why a fee cannot be saved, in words for the form, or null when it can. */
export function feeProblem(draft: FeeDraft, fees: readonly SavedFee[], today: Day): string | null {
  const { usd, from, to } = draft;
  const cents = usd * 100;
  if (!(usd >= 0.01 && usd <= MAX_USD) || Math.abs(cents - Math.round(cents)) > 1e-4)
    return 'Enter what you paid in US dollars, such as 20 or 21.60.';
  if (!isDay(from) || !isDay(to)) return 'Choose the first and last day this payment covers.';
  if (to < from) return 'The last day must be on or after the first day.';
  if (from > today) return 'This period has not started yet. Add it once you have paid.';
  if (daysBetween(from, today) > MAX_AGE_DAYS) return 'Choose a period from the last three years.';
  if (dayCount({ from, to }) > 366) return 'A billing period can be a year at most.';
  const clash = fees.find(
    (f) => f.id !== draft.id && f.account === draft.account && f.from <= to && from <= f.to
  );
  return clash
    ? `This account already has a fee for ${spanText(clash, today)}. Change that one, or choose other days.`
    : null;
}
