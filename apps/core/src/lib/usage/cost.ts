// What the Cost tab reads from /api/usage/cost, and its words. Pure: no fetch, no DOM.
import type { CostReport, Costs } from '../server/ai/usage-cost.ts';
import type { PriceStatus } from '../server/ai/price-updates.ts';
import { dateWords } from '@uuli/contract';
import { spanOf } from './report.ts';
import { spanWords } from './span.ts';

export type { CostReport, Costs, PriceStatus };
export const COST_LENSES = ['Models', 'Providers', 'Features'] as const;
export type CostLens = (typeof COST_LENSES)[number];

const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
/** Whole cents. A real cost under a cent never reads as free. */
export const money = (usd: number) => (usd > 0 && usd < 0.01 ? '<$0.01' : dollars.format(usd));

/** One amount, or both ends when the ledger leaves the price between two. */
export function moneyRange({ low, high }: { low: number; high: number }) {
  const [from, to] = [money(low), money(high)];
  return from === to ? to : from + ' to ' + to;
}

/** Requests that could have an API price. A model on this computer has none to miss. */
export const priceable = (c: Costs) => c.requests - c.unpriced.local;
/**
 * The reported tokens of those requests. With `unsureTokens` this is the most there can have been,
 * so a share of it is the least that was priced.
 */
export const priceableTokens = (c: Costs) => c.tokens - c.localTokens;

/**
 * Whether an estimate leaves requests or tokens out, so the full figure may be higher. A request
 * with no token count may have used none.
 */
export const incomplete = (c: Costs) => c.priced < priceable(c) || c.partial > 0;
export const estimateWords = (c: Costs) =>
  c.priced ? moneyRange(c) + (incomplete(c) ? '+' : '') : null;

const REASONS: [keyof Costs['unpriced'], string][] = [
  ['model', 'No checked price for the model'],
  ['date', 'Sent before the first day of a checked price'],
  ['uncounted', 'No token count reported'],
  [
    'repeated',
    'Codex chats saved by an older Uuli. Their counts may include earlier turns again, and Uuli can’t tell which do'
  ],
  ['split', 'Missing the input, output or cache count a price needs'],
  ['local', 'Ran on this computer, so there is no API price']
];
/** What the estimate leaves out and why, for the reasons that apply. */
export const gaps = (c: Costs) =>
  [
    ...REASONS.map(([why, text]) => ({ why, text, requests: c.unpriced[why] })),
    {
      why: 'partial' as const,
      text: 'Cache tokens with no checked price. The rest of the request is priced',
      requests: c.partial
    }
  ].filter((gap) => gap.requests);

export function costLede(report: CostReport | undefined, now = new Date()) {
  if (!report) return 'What your AI’s tokens would cost at public API prices.';
  const { totals } = report;
  const span = spanWords(spanOf(report) ?? '7d', now);
  if (!totals.requests) return 'Uuli has no AI requests saved ' + span + '.';
  if (!totals.priced) return 'Uuli can’t price any of your AI requests ' + span + '.';
  const part = incomplete(totals) ? 'The tokens Uuli can price' : 'Your tokens';
  return part + ' ' + span + ' would cost about ' + moneyRange(totals) + ' at API prices.';
}

/** The last moment the report covers. Chosen days end at the next midnight, which is not in them. */
export const lastShown = ({ days, until }: Pick<CostReport, 'days' | 'until'>) =>
  days ? until - 1 : until;

/** One page read on one day. The same page can be read again for a later price. */
export const sourceKey = (s: { url: string; checked: string }) =>
  JSON.stringify([s.url, s.checked]);
/** Every page the report's prices came from, once for each day it was read. */
export const usedSources = (report: Pick<CostReport, 'groups'>) => [
  ...new Map(report.groups.Models.flatMap((m) => m.sources).map((s) => [sourceKey(s), s])).values()
];

/** How a price was worked out when its page does not list it, with the models it is for. */
export function priceNotes(report: Pick<CostReport, 'groups'>) {
  const notes = new Map<string, Set<string>>();
  for (const { name, note } of report.groups.Models.flatMap((m) => m.sources))
    if (note) notes.set(note, (notes.get(note) ?? new Set()).add(name));
  return [...notes].map(([note, names]) => ({ note, names: [...names].join(', ') }));
}

/** A source's own page, since one site can hold several. */
export function sourceName(url: string) {
  const { hostname, pathname } = new URL(url);
  return hostname.replace(/^www\./, '') + pathname.replace(/\/$/, '');
}

/** Where price updates stand, in a line under their switch. */
export function priceWords(s: PriceStatus, now = new Date()): string {
  const using =
    'Uuli is using the ' +
    (s.prices.downloaded ? 'last prices it downloaded' : 'prices that came with the app') +
    ', from ' +
    dateWords(s.prices.published, now) +
    '.';
  if (!s.available) return 'Price updates aren’t available yet. ' + using;
  if (s.privateMode) return 'Paused while Private mode is on. ' + using;
  if (!s.on) return using;
  if (s.checking) return 'Checking for new prices…';
  const next = s.next === null ? '' : ' Next check after ' + dateWords(new Date(s.next), now) + '.';
  if (!s.last) return using + next;
  const at = dateWords(new Date(s.last.at), now);
  if (s.last.result === 'failed')
    return 'Couldn’t get new prices. Last tried ' + at + '. ' + using + next;
  const found = s.last.result === 'updated' ? 'New prices saved.' : 'No newer prices.';
  return 'Last checked ' + at + '. ' + found + next;
}
