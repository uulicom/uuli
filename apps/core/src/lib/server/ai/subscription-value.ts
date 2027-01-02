// The fees the person typed, kept in the `usage-fees` setting, and each one beside its own account's
// work on the same days. It reads the local ledger and sends nothing. It holds no price: the Cost
// tab's engine answers through an `Estimator`, for one login at a time.
// docs/decisions/2027-01-01_subscription-value.md
import { randomUUID } from 'node:crypto';
import { addDays, dayOf, isDay, startOfDay, type Day } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { z } from 'zod';
import { AI_NAME } from '../../chats/progress.ts';
import {
  byPeriod,
  coverage,
  feeProblem,
  fromCosts,
  PLANNED,
  type ApiEstimate,
  type Planned,
  type SubscriptionReport
} from '../../usage/subscriptions.ts';
import type { PriceCatalog } from './prices.ts';
import { costs, providerCosts } from './usage-cost.ts';
import { defaultFolder, loginOf, oneByOne, seenLogins, type Login } from './usage-logins.ts';
import { planProfiles } from './usage-summary.ts';

export const FEES = 'usage-fees';
const MAX_FEES = 200;

const day = z.custom<Day>(isDay);
const draft = z.strictObject({
  id: z.uuid().optional(),
  account: z.string().min(1).max(64),
  usd: z.number(),
  from: day,
  to: day
});
const fee = draft.extend({
  id: z.uuid(),
  cli: z.enum(PLANNED),
  /** The login's folder name, as the ledger writes it. Never sent to the page. */
  folder: z.string().min(1).max(255),
  /** The account's name when the fee was saved, for after it is disconnected. */
  label: z.string().max(255),
  /** Restored for an account Uuli did not know here, so this ledger has none of its requests. */
  elsewhere: z.literal(true).optional()
});
type Fee = z.infer<typeof fee>;

/** A fee Uuli will not save, with the reason in words for the person. */
export class FeeRefused extends Error {}

/** One account's requests, as the ledger names them, on whole days: `from` in, `until` out. */
export interface EstimateScope {
  /** The ledger's `to_ai`. */
  cli: Planned;
  /** The ledger's `profile`. */
  folder: string;
  /** This is the default login, so a row with no profile is its own too. */
  orNone: boolean;
  from: Date;
  until: Date;
}
/** The pricing engine's answer for one scope. It must ask no provider. */
export type Estimator = (scope: EstimateScope) => Promise<ApiEstimate>;

/**
 * The Cost tab's engine, asked for one login. Pass the same clock and prices for every fee in a
 * report. Which days the ledger holds is settled before this is asked (`coverage`).
 */
export const costEstimator =
  (now: Date, catalogs: readonly PriceCatalog[]): Estimator =>
  async ({ cli, folder, orNone, from, until }) => {
    const login = { provider: cli, folder, orNone };
    const { providers } = await providerCosts(from, until, now, catalogs, login);
    // One login has one provider, or none when it sent nothing on these days.
    return fromCosts(providers[0] ?? costs());
  };

// A list it cannot read throws, so a save never replaces it with a shorter one.
const readFees = async () =>
  z.array(fee).parse((await (await memory()).getSetting<unknown>(FEES)) ?? []);

async function accounts() {
  return (await planProfiles()).flatMap(({ id, label, agent }) => {
    const login = loginOf(agent);
    return login ? [{ ...login, id, label }] : [];
  });
}

const feeJob = oneByOne();

const change = (next: (fees: Fee[]) => Fee[] | Promise<Fee[]>, read = readFees) =>
  feeJob(async () => {
    const fees = await next(await read());
    await (await memory()).setSetting(FEES, fees);
  });

/** The accounts connected now, and every login that could have sent a row in this ledger. */
async function logins(today: Day) {
  const connected = await accounts();
  return { connected, ...(await seenLogins(connected, today)) };
}

export function saveFee(input: unknown, now = new Date()) {
  return change(async (fees) => {
    const typed = draft.safeParse(input);
    if (!typed.success) throw new FeeRefused('Check the amount and the dates.');
    const { id, account, usd, from, to } = typed.data;
    const before = fees.find((f) => f.id === id);
    if (id && !before)
      throw new FeeRefused(
        'This fee was already removed. Cancel, then add it again if you still need it.'
      );
    const problem = feeProblem(typed.data, fees, dayOf(now));
    if (problem) throw new FeeRefused(problem);
    // A disconnected account keeps its fees, so they can still be changed.
    const owner =
      (await logins(dayOf(now))).connected.find((a) => a.id === account) ??
      (before?.account === account ? before : undefined);
    if (!owner)
      throw new FeeRefused('That account is not connected now. Choose a connected account.');
    if (!before && fees.length >= MAX_FEES)
      throw new FeeRefused(`Uuli keeps up to ${MAX_FEES} fees. Remove an old one first.`);
    const { cli, folder, label } = owner;
    const saved: Fee = { id: id ?? randomUUID(), account, usd, from, to, cli, folder, label };
    if (owner === before && before.elsewhere) saved.elsewhere = true;
    return [...fees.filter((f) => f.id !== id), saved];
  });
}

export const removeFee = (id: unknown) => change((fees) => fees.filter((f) => f.id !== id));

/**
 * Puts an export's fees back beside the ones already here, which win. The file could have been
 * edited, so each fee is checked as if it were typed, and one that does not fit is left out.
 */
export function restoreFees(saved: unknown, now = new Date()) {
  // A list here that cannot be read is what a restore is for. Any other failure still stops it.
  const read = () =>
    readFees().catch((e) => {
      if (e instanceof z.ZodError) return [];
      throw e;
    });
  return change(async (fees) => {
    const all = [...fees];
    const known = fees.filter((f) => !f.elsewhere).map((f) => f.account);
    const localAccounts = new Set([
      ...(await logins(dayOf(now))).seen.map((l) => l.account),
      ...known
    ]);
    for (const item of Array.isArray(saved) ? saved : []) {
      const typed = fee.safeParse(item);
      if (!typed.success || all.length >= MAX_FEES) continue;
      const { elsewhere: _, ...data } = typed.data;
      if (all.some((f) => f.id === data.id)) continue;
      // An old fee was fine when it was typed, so its age is no reason to lose it now.
      const then = data.to < dayOf(now) ? data.to : dayOf(now);
      if (!feeProblem(data, all, then))
        all.push(localAccounts.has(data.account) ? data : { ...data, elsewhere: true });
    }
    return all;
  }, read);
}

/** Every fee beside its own account's estimate for the days the ledger can answer for. */
export async function subscriptionReport(
  estimate: Estimator | null,
  now = new Date()
): Promise<SubscriptionReport> {
  const today = dayOf(now);
  const fees = await readFees();
  const { connected, seen, unread } = await logins(today);
  // Any row shows the ledger was running, so this looks at every exit, not only AI requests.
  const { rows } = await (
    await memory()
  ).db.query<{ first: Date | null }>('select min(at) as first from egress');
  const first = rows[0].first && dayOf(rows[0].first);

  const listed = new Set(seen.map((l) => l.account));
  // Who could have sent requests under a ledger name. A fee saved here for a login that is not on
  // the list still counts as one. When part of the list could not be read, it sent nothing after
  // the day that was found, or it would be on the list again.
  const owners: Login[] = [
    ...seen,
    ...fees
      .filter((f) => !f.elsewhere && !listed.has(f.account))
      .map(({ account, cli, folder }) => ({
        account,
        cli,
        folder,
        ...(unread && { gone: unread })
      }))
  ];

  const values = await Promise.all(
    fees.map(async ({ folder, elsewhere, ...f }) => {
      const live = connected.find((a) => a.id === f.account);
      const covered = coverage(f, today, first);
      const { days } = covered;
      // Once its account has been connected here, a restored fee is like any other.
      const away = !!elsewhere && !listed.has(f.account);
      // Part of the list of logins was unreadable then, so nobody can say whose the requests are.
      const unsure = days && unread && days.from <= unread ? unread : null;
      // Another login with this name, unless it left before the first compared day.
      const shared = owners.some(
        (o) =>
          o.account !== f.account &&
          o.cli === f.cli &&
          o.folder === folder &&
          !(o.gone && days && o.gone < days.from)
      );
      return {
        ...f,
        label: live?.label ?? f.label,
        provider: AI_NAME[f.cli],
        connected: !!live,
        coverage: covered,
        shared,
        restored: away,
        unread: unsure,
        estimate:
          estimate && days && !shared && !away && !unsure
            ? await estimate({
                cli: f.cli,
                folder,
                orNone: folder === defaultFolder(f.cli),
                from: startOfDay(days.from),
                until: startOfDay(addDays(days.to, 1))
              })
            : null
      };
    })
  );
  return {
    today,
    accounts: connected.map(({ id, label, cli }) => ({ id, label, cli, provider: AI_NAME[cli] })),
    fees: values.sort(byPeriod)
  };
}
