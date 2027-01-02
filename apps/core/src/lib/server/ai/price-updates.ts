// New API prices for Usage's cost estimates, only while the user has them switched on: one GET of
// one fixed public file, at most once in 24 hours. It says nothing about the user, their models or
// their usage. docs/decisions/2027-01-01_price-updates-with-a-yes.md
import type { KeyLike } from 'node:crypto';
import { DAY_MS, HOUR_MS, type AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { record } from '../diagnostics.ts';
import { openGate } from '../gate/index.ts';
import { isScratchCopy } from '../homes.ts';
import { recorded } from './ledger.ts';
import { PRICES } from './price-catalog.ts';
import { openSigned } from './price-file.ts';
import type { PriceCatalog } from './prices.ts';

/** The one address a price file comes from, and the public keys that may sign it, by key id. */
export interface PriceFeed {
  url: string;
  keys: ReadonlyMap<string, KeyLike>;
}

/**
 * Null until the host passes the privacy checks in `docs/price-catalog.md` and a signing key
 * exists. While it is null nothing can be switched on or asked for.
 */
const PRICE_FEED = null as PriceFeed | null;

/** The feed this copy may use. A scratch copy shows an invented person and asks nothing. */
export const liveFeed = (env = process.env, feed = PRICE_FEED) =>
  isScratchCopy(env) ? null : feed;

const KEY = 'price-updates';
const FILE_BYTES = 1024 * 1024;
const FILE_MS = 10_000;

interface Saved {
  on?: boolean;
  /** The last signed file that passed every check, as it came. */
  file?: string;
  last?: { at: string; result: 'updated' | 'current' | 'failed' };
}
type Outcome = 'updated' | 'current' | 'older' | 'refused' | 'failed' | 'stopped';

const savedState = async () => (await (await memory()).getSetting<Saved>(KEY)) ?? {};
const isPrivate = async () =>
  (await (await memory()).getSetting<AccessChoice>('access'))?.privateMode === true;
const allowed = async () => (await savedState()).on === true && !(await isPrivate());

let stop = new AbortController();
let queue: Promise<unknown> = Promise.resolve();
let checking = false;

/** Ends a request in flight. Nothing it brings back is kept. */
export function cancelPriceCheck() {
  stop.abort();
  stop = new AbortController();
}

/**
 * When a price file was last asked for. The ledger row written before each request is the clock,
 * so a restart, a switch off and on, or a reset of memory cannot start the 24 hours again. A row
 * more than a day ahead was written while this computer's clock was wrong.
 */
async function lastAsked(now: number): Promise<number | null> {
  const { rows } = await (
    await memory()
  ).db.query<{ at: Date }>(
    `select at from egress where purpose = 'price-update' and at > $1 and at <= $2
     order by at desc limit 1`,
    [new Date(now - DAY_MS).toISOString(), new Date(now + DAY_MS).toISOString()]
  );
  return rows[0] ? +rows[0].at : null;
}

/** The downloaded catalog, checked again with the keys trusted now, when it beats the app's own. */
function newer(file: string | undefined, feed: PriceFeed | null): PriceCatalog | null {
  if (!file || !feed) return null;
  try {
    const catalog = openSigned(file, feed.keys);
    return catalog.version > PRICES.version ? catalog : null;
  } catch {
    return null;
  }
}

/** The prices to estimate with: the last verified download, or the ones the app shipped with. */
export async function currentPrices(feed = liveFeed()): Promise<PriceCatalog> {
  return newer((await savedState()).file, feed) ?? PRICES;
}

/** The body as text, or null past the size a price file can have. */
async function textOf(res: Response): Promise<string | null> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of res.body ?? []) {
    size += part.byteLength;
    if (size > FILE_BYTES) return null;
    parts.push(part);
  }
  return Buffer.concat(parts).toString('utf8');
}

async function ask(feed: PriceFeed, signal: AbortSignal): Promise<string | null> {
  const limit = AbortSignal.any([signal, AbortSignal.timeout(FILE_MS)]);
  const row = await recorded(
    {
      gate: await openGate('price-update'),
      to: 'prices:' + new URL(feed.url).host,
      profile: null,
      model: null,
      tools: false,
      pieces: 0,
      bytes: 0
    },
    async () => {
      // The switch may have changed while the row was written.
      if (!(await allowed())) throw new Error('Price updates are off');
      limit.throwIfAborted();
      // The same request from every copy. No ETag or date goes back, since a host could make
      // either one unique to a reader.
      const res = await fetch(feed.url, {
        headers: { accept: 'application/json', 'user-agent': 'Uuli' },
        redirect: 'error',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
        signal: limit
      });
      const text = res.status === 200 ? await textOf(res) : null;
      if (text === null) await res.body?.cancel().catch(() => {});
      return { ok: text !== null, tokens: null, text };
    }
  );
  return row.ledgerId === null ? null : row.out.text;
}

/** Keeps a result only while the switch is still on, in one statement. */
async function keep(fields: Omit<Saved, 'on'>) {
  await (
    await memory()
  ).db.query(
    `update settings set value = value || $2::jsonb where key = $1 and value ->> 'on' = 'true'`,
    [KEY, JSON.stringify(fields)]
  );
}

async function attempt(
  feed: PriceFeed,
  signal: AbortSignal,
  begun: () => void
): Promise<Outcome | null> {
  if (signal.aborted || !(await allowed()) || (await lastAsked(Date.now())) !== null) return null;
  checking = true;
  begun();
  const start = performance.now();
  let outcome: Outcome = 'failed';
  let file: string | undefined;
  try {
    const text = await ask(feed, signal);
    if (text !== null) {
      outcome = 'refused';
      const { version } = openSigned(text, feed.keys);
      const have = (await currentPrices(feed)).version;
      outcome = version > have ? 'updated' : version === have ? 'current' : 'older';
      if (outcome === 'updated') file = text;
    }
  } catch {
    // Offline, too slow, redirected, switched off or not a file Uuli can trust. The prices stay.
  }
  if (signal.aborted) outcome = 'stopped';
  else {
    const result =
      outcome === 'updated'
        ? 'updated'
        : outcome === 'current' || outcome === 'older'
          ? 'current'
          : 'failed';
    await keep({ ...(file && { file }), last: { at: new Date().toISOString(), result } });
  }
  const bad = outcome === 'failed' || outcome === 'refused';
  const ms = Math.round(performance.now() - start);
  record('prices.check', { outcome, ms }, bad ? 'warn' : 'info');
  return outcome;
}

/**
 * Asks for the price file when the switch is on and 24 hours have passed. One at a time. `begun`
 * runs once a check is due and starting.
 */
export function checkPrices(feed = liveFeed(), begun = () => {}): Promise<Outcome | null> {
  if (!feed) return Promise.resolve(null);
  const { signal } = stop;
  const run = queue
    .then(() => attempt(feed, signal, begun))
    .catch(() => null)
    .finally(() => (checking = false));
  queue = run;
  return run;
}

/** Saves the switch. On asks straight away when a check is due. Off ends one in flight. */
export async function setPriceUpdates(on: boolean, feed = liveFeed()): Promise<boolean> {
  if (on && (!feed || (await isPrivate()))) return false;
  if (!on) cancelPriceCheck();
  await (await memory()).mergeSetting(KEY, { on });
  // Answers once a check has started or none is due, and never waits for the host.
  if (on) await new Promise<void>((done) => void checkPrices(feed, done).then(() => done()));
  // Again, for a check that began while the choice was being saved.
  else cancelPriceCheck();
  return true;
}

export async function priceStatus(feed = liveFeed()) {
  const saved = await savedState();
  const on = saved.on === true;
  const asked = on ? await lastAsked(Date.now()) : null;
  const downloaded = newer(saved.file, feed);
  return {
    on,
    /** False while this copy has no checked host to ask. */
    available: !!feed,
    privateMode: await isPrivate(),
    checking: on && checking,
    last: (on && saved.last) || null,
    /** The earliest the next request can go, once one has. */
    next: asked === null ? null : asked + DAY_MS,
    prices: { published: (downloaded ?? PRICES).published, downloaded: !!downloaded }
  };
}
export type PriceStatus = Awaited<ReturnType<typeof priceStatus>>;

/** The server's clock for price checks. With no feed it never starts. */
export function startPriceChecks(feed = liveFeed()) {
  if (!feed) return;
  void checkPrices(feed);
  setInterval(() => void checkPrices(feed), HOUR_MS).unref();
}
