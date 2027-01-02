// Every login that was connected or sent a request beside this ledger. The ledger keeps only a folder
// name, so this is what says whether two logins could have sent the same rows. It is kept in the
// `usage-logins` setting, holds no request, and an export leaves it out, like the ledger.
// docs/decisions/2027-01-01_subscription-value.md
import { basename } from 'node:path';
import { dayOf, isDay, type AgentChoice, type Day } from '@uuli/contract';
import { defaultProfileDir } from '@uuli/funnel';
import { memory } from '@uuli/memory';
import { z } from 'zod';
import { PLANNED, type Planned } from '../../usage/subscriptions.ts';
import { readHome } from '../homes.ts';
import { profileId } from '../mcp-grants.ts';

export const LOGINS = 'usage-logins';

const day = z.custom<Day>(isDay);
const login = z.strictObject({
  account: z.string().min(1).max(64),
  cli: z.enum(PLANNED),
  /** The login's folder name, as the ledger writes it. */
  folder: z.string().min(1).max(255),
  /** The first day it was found disconnected. A request it sends after that takes this away. */
  gone: day.optional()
});
export type Login = z.infer<typeof login>;
/** Entries that could not be read, kept as they were, with the day they were found. */
const unread = z.strictObject({ unread: day, saved: z.array(z.unknown()) });

interface Logins {
  seen: Login[];
  /** Another login could have sent any request up to this day, because its entry was unreadable. */
  unread: Day | null;
}

/** Runs one job at a time, so two quick changes to a setting cannot drop each other. */
export function oneByOne() {
  let last: Promise<unknown> = Promise.resolve();
  return <T>(job: () => Promise<T>): Promise<T> => {
    const run = last.then(job);
    last = run.catch(() => {});
    return run;
  };
}
const loginJob = oneByOne();

export const defaultFolder = (cli: Planned) => {
  const home = readHome();
  return home && basename(defaultProfileDir(home, cli));
};

/** The login as the ledger names it, or null for an AI that is not sold as a plan. */
export function loginOf(agent: AgentChoice): Login | null {
  const cli = PLANNED.find((c) => c === agent.cli);
  const home = readHome();
  const profileDir = agent.profileDir ?? (cli && home && defaultProfileDir(home, cli));
  return cli && profileDir
    ? { account: profileId({ cli, profileDir }), cli, folder: basename(profileDir) }
    : null;
}

/** What can be read, and the rest set aside under today. Nothing that was saved is dropped. */
function parse(saved: unknown, today: Day) {
  const seen: Login[] = [];
  const lost: z.infer<typeof unread>[] = [];
  const broken: unknown[] = [];
  for (const item of Array.isArray(saved) ? saved : saved === null ? [] : [saved]) {
    const [known, old] = [login.safeParse(item), unread.safeParse(item)];
    if (known.success) seen.push(known.data);
    else if (old.success) lost.push(old.data);
    else broken.push(item);
  }
  if (broken.length) lost.push({ unread: today, saved: broken });
  return { seen, lost, broken: broken.length > 0 };
}

const change = (today: Day, next: (seen: Login[]) => Login[]): Promise<Logins> =>
  loginJob(async () => {
    const mem = await memory();
    const { seen: before, lost, broken } = parse(await mem.getSetting<unknown>(LOGINS), today);
    const seen = next(before);
    const text = (list: Login[]) =>
      JSON.stringify(list.map((l) => [l.account, l.cli, l.folder, l.gone ?? null]).sort());
    if (broken || text(seen) !== text(before)) await mem.setSetting(LOGINS, [...seen, ...lost]);
    const days = lost.map((l) => l.unread).sort();
    return { seen, unread: days.at(-1) ?? null };
  });

/** The list with the logins connected now. One that is not connected is gone, from today on. */
export const seenLogins = (connected: readonly Login[], today: Day) =>
  change(today, (before) => {
    const live = new Set(connected.map((l) => l.account));
    return [
      ...connected.map(({ account, cli, folder }) => ({ account, cli, folder })),
      ...before.filter((l) => !live.has(l.account)).map((l) => ({ ...l, gone: l.gone ?? today }))
    ];
  });

/**
 * Before a login sends, so its request is never taken for another's. A login that came back is no
 * longer gone, even when nobody opens the Cost tab before it leaves again. A failure never stops the
 * request: the ledger row that follows needs the same memory, and nothing is sent without that.
 */
export async function noteLogin(agent: AgentChoice) {
  const used = loginOf(agent);
  if (!used) return;
  try {
    await change(dayOf(new Date()), (before) =>
      before.some((l) => l.account === used.account && !l.gone)
        ? before
        : [...before.filter((l) => l.account !== used.account), used]
    );
  } catch {
    console.error('uuli: login not noted');
  }
}
