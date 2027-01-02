// Invented plans, fees and estimates for `/dev/subscriptions` and the tests. No amount here is a
// real price, and nothing is read or saved.
import type { Day } from '@uuli/contract';
import { AI_NAME } from '../chats/progress.ts';
import { dayCount, type DayRange } from './span.ts';
import {
  byPeriod,
  coverage,
  lastDay,
  type ApiEstimate,
  type FeeAccount,
  type FeeDraft,
  type FeeValue,
  type SavedFee,
  type SubscriptionReport
} from './subscriptions.ts';

export const TODAY: Day = '2026-12-20';
/** The day the sample ledger began. */
const FIRST: Day = '2026-10-30';
/** The day the sample list of past logins was found unreadable. */
const UNREAD: Day = '2026-12-07';

export const ACCOUNTS: FeeAccount[] = [
  { id: 'claude-home', label: 'Orchard', cli: 'claude', provider: AI_NAME.claude },
  { id: 'codex-home', label: 'Workshop', cli: 'codex', provider: AI_NAME.codex },
  { id: 'grok-home', label: 'Lighthouse', cli: 'grok', provider: AI_NAME.grok }
];
export const FEES: SavedFee[] = [
  // A whole month, all of it known.
  { id: 'f1', account: 'claude-home', usd: 100, from: '2026-11-08', to: '2026-12-07' },
  // Still running.
  { id: 'f2', account: 'claude-home', usd: 100, from: '2026-12-08', to: '2027-01-07' },
  // A year, of which the ledger holds a part, with some requests it cannot price.
  { id: 'f3', account: 'codex-home', usd: 200, from: '2026-03-01', to: '2027-02-28' },
  // A plan that did less than its fee.
  { id: 'f4', account: 'grok-home', usd: 30, from: '2026-11-15', to: '2026-12-14' },
  // Over before the ledger's 90 days.
  {
    id: 'f5',
    account: 'grok-home',
    usd: 30,
    from: '2026-08-01',
    to: lastDay('2026-08-01', 'month')
  }
];

/** Sample work for each day: requests, those with no token count, tokens and the two ends in dollars. */
const DAILY: Record<
  string,
  { requests: number; uncounted: number; tokens: number; low: number; high: number }
> = {
  'claude-home': { requests: 41, uncounted: 0, tokens: 2_400_000, low: 11.2, high: 12.6 },
  // Some project chats were picked up again, and those report no count.
  'codex-home': { requests: 18, uncounted: 2, tokens: 900_000, low: 1.9, high: 1.9 },
  'grok-home': { requests: 3, uncounted: 0, tokens: 150_000, low: 0.35, high: 0.35 }
};
export function sampleEstimate(account: string, days: DayRange): ApiEstimate {
  const n = dayCount(days);
  const day = DAILY[account];
  const [requests, uncounted, tokens] = [day.requests * n, day.uncounted * n, day.tokens * n];
  return {
    requests,
    priced: requests - uncounted,
    partial: 0,
    low: day.low * n,
    high: day.high * n,
    left: uncounted ? [{ text: 'No token count reported', requests: uncounted }] : [],
    tokens: { priced: tokens, reported: tokens, unsure: 0 }
  };
}

/** The report the server would give for these fees. `priced` off is the card with no estimate. */
export function sampleReport(
  fees: readonly SavedFee[] = FEES,
  {
    priced = true,
    first = FIRST,
    today = TODAY
  }: { priced?: boolean; first?: Day; today?: Day } = {}
): SubscriptionReport {
  const values = fees.map((fee): FeeValue => {
    const { label, cli, provider } = ACCOUNTS.find((a) => a.id === fee.account)!;
    const covered = coverage(fee, today, first);
    return {
      ...fee,
      label,
      cli,
      provider,
      connected: true,
      shared: false,
      restored: false,
      unread: null,
      coverage: covered,
      estimate: priced && covered.days ? sampleEstimate(fee.account, covered.days) : null
    };
  });
  return { today, accounts: ACCOUNTS, fees: values.sort(byPeriod) };
}

/** Saves a fee into a list, as the server does. */
export const withFee = (fees: readonly SavedFee[], fee: FeeDraft): SavedFee[] => {
  const id = fee.id ?? 'new-' + fee.account + '-' + fee.from;
  return [...fees.filter((f) => f.id !== id), { ...fee, id }];
};

/** A fee that came back from an export, for a login this computer never had. */
export const asRestored = (fee: FeeValue): FeeValue => ({
  ...fee,
  connected: false,
  restored: true,
  estimate: null
});
/** A fee whose days could belong to a past login Uuli could not read. */
export const asUnread = (fee: FeeValue): FeeValue =>
  fee.coverage.days && fee.coverage.days.from <= UNREAD
    ? { ...fee, unread: UNREAD, estimate: null }
    : fee;
