import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AwakeAction, PhoneAwake, Peer } from '@uuli/remote-protocol';
import { awakeRequested } from '../watch/list-events.ts';
import { assertActive } from './ledger.ts';
import { alertDelivery, pairing } from './inbox.ts';
import type { AlertTransport } from './alerts.ts';
import { memory } from '@uuli/memory';

const change = { type: z.literal('awake.change'), review: z.uuid(), confirmed: z.literal(true) };
export const awakeActions = [
  z.strictObject({ type: z.literal('awake.status') }),
  z.strictObject({ type: z.literal('awake.reminders'), hour: z.boolean(), final: z.boolean() }),
  z.discriminatedUnion('operation', [
    z.strictObject({
      ...change,
      operation: z.enum(['start', 'extend']),
      seconds: z.literal([1800, 3600, 14400])
    }),
    z.strictObject({ ...change, operation: z.literal('stop') })
  ])
] as const;
const timer = z.strictObject({
  mode: z.enum(['timed', 'until', 'indefinite', 'while-working']).nullable(),
  startedAtMs: z.int().nonnegative().nullable(),
  endsAtMs: z.int().nonnegative().nullable(),
  minBatteryPercent: z.int().min(0).max(100).nullable()
});
const status = { type: 'awake.status' } as const;
type Job = { id: string; action: AwakeAction; expected?: PhoneAwake; expires: number };
type Pending = {
  job: Job;
  check: () => Promise<void>;
  claimed: boolean;
  finish: (value?: PhoneAwake) => void;
};
// The local SSE stream carries only a wake signal. The main window claims a
// single fresh job via the same authenticated loopback route as device settings.
const shared = globalThis as typeof globalThis & {
  uuliPower?: { job?: Pending; listeners: Set<(s: PhoneAwake) => void> };
};
const state = (shared.uuliPower ??= { listeners: new Set() });
export function askShell(action: AwakeAction, check: Pending['check'], expected?: PhoneAwake) {
  return new Promise<PhoneAwake>((resolve, reject) => {
    if (state.job) return reject(Error('Keep Awake busy'));
    const job: Job = { id: randomUUID(), action, expected, expires: Date.now() + 5000 };
    const finish = (s?: PhoneAwake) => {
      if (state.job?.job !== job) return;
      clearTimeout(timeout);
      delete state.job;
      if (s) resolve(s);
      else reject(Error('Check Keep Awake again'));
    };
    const timeout = setTimeout(finish, 5000);
    state.job = { job, check, claimed: false, finish };
    awakeRequested();
  });
}
export async function claimPower() {
  const item = state.job;
  if (!item || item.claimed) return null;
  item.claimed = true;
  try {
    await item.check();
  } catch {
    item.finish();
    return null;
  }
  return state.job === item && item.job.expires > Date.now() ? item.job : null;
}
export async function allowPower(id: unknown) {
  const item = state.job;
  if (!item?.claimed || item.job.id !== id || item.job.action.type !== 'awake.change') return false;
  try {
    await item.check();
  } catch {
    item.finish();
    return false;
  }
  return state.job === item && item.job.expires > Date.now();
}
export function finishPower(body: { id: unknown; status: unknown }) {
  const item = state.job;
  if (item?.claimed && item.job.id === body.id)
    item.finish(item.job.expires > Date.now() ? timer.safeParse(body.status).data : undefined);
  return {};
}
export function observePower(body: { status: unknown }) {
  const s = timer.safeParse(body.status).data;
  if (s) for (const listener of state.listeners) listener(s);
  return {};
}
type Preferences = { hour: boolean; final: boolean };
const key = (p: Peer) => 'phone-awake-' + pairing(p);
async function preferences(p: Peer) {
  return (await (await memory()).getSetting<Preferences>(key(p))) ?? { hour: false, final: false };
}
export function phoneAwake(transport?: AlertTransport, ready: (p?: Peer) => boolean = () => false) {
  const reviews = new Map<string, { id: string; expires: number; s: PhoneAwake }>();
  let stop = () => {};
  const routes = new Map<string, string>();
  if (transport) stop = reminders(transport, ready, routes);
  return {
    matches(peer: Peer, handle: string) {
      return routes.get(handle) === pairing(peer);
    },
    close() {
      stop();
      reviews.clear();
    },
    forget(id: string) {
      reviews.delete(id);
    },
    async request(peer: Peer, action: AwakeAction, check: Pending['check']) {
      const id = peer.deviceId,
        review = reviews.get(id);
      reviews.delete(id);
      if (action.type === 'awake.change') {
        if (
          !review ||
          action.review !== review.id ||
          review.expires <= Date.now() ||
          (action.operation === 'stop' ? 'seconds' in action : !action.seconds) ||
          (action.operation === 'start' ? review.s.mode !== null : !review.s.endsAtMs)
        )
          throw Error();
      }
      if (action.type === 'awake.reminders') {
        if (!transport) throw Error();
        await check();
        await (await memory()).setSetting(key(peer), { hour: action.hour, final: action.final });
      }
      const s = await askShell(
        action.type === 'awake.reminders' ? status : action,
        check,
        action.type === 'awake.change' ? review?.s : undefined
      );
      const prefs = transport ? await preferences(peer) : undefined;
      await check();
      const token = randomUUID();
      reviews.set(id, { id: token, expires: Date.now() + 90_000, s });
      return { awake: { ...s, review: token, reminders: prefs } };
    }
  };
}

// Only a live, opted-in Relay transport can arm remote reminders. Recheck the
// native timer at delivery because the computer may have slept or hit cutoff.
function reminders(
  transport: AlertTransport,
  ready: (p?: Peer) => boolean,
  routes: Map<string, string>
) {
  let end: number | null = null,
    closed = false;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  function clear() {
    for (const t of timers) clearTimeout(t);
    timers.clear();
    routes.clear();
  }
  function observe(s: PhoneAwake) {
    if (s.endsAtMs === end) return;
    clear();
    end = s.endsAtMs;
    if (!end) return;
    const expected = end;
    for (const [pref, lead] of [
      ['hour', 3600000],
      ['final', 300000]
    ] as const) {
      const delay = end - lead - Date.now();
      if (delay <= 0) continue;
      const t = setTimeout(() => {
        timers.delete(t);
        void notify(expected, pref, lead).catch(() => {});
      }, delay);
      timers.add(t);
    }
  }
  async function notify(expected: number, pref: keyof Preferences, lead: number) {
    const valid = () =>
      !closed &&
      ready() &&
      expected === end &&
      expected > Date.now() &&
      Date.now() <= expected - lead + 60000;
    if (!valid()) return;
    let current: PhoneAwake | undefined;
    for (let attempt = 0; attempt < 5 && valid(); attempt++) {
      try {
        current = await askShell(status, () => assertActive(valid));
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 1200));
      }
    }
    if (!current) return;
    if (current.endsAtMs !== expected || !valid()) return;
    const peers = transport.peers();
    await Promise.allSettled(
      peers.map(async (peer) => {
        const mode = await alertDelivery(peer, peers, 'reminder');
        if (!mode || !(await preferences(peer))[pref]) return;
        await assertActive(() => valid() && ready(peer));
        const handle = randomUUID();
        routes.set(handle, pairing(peer));
        await transport
          .send(peer.deviceId, 'reminder', {
            handle,
            group: randomUUID(),
            quiet: mode.quiet,
            ttl: Math.min(120, Math.ceil((expected - Date.now()) / 1000))
          })
          .catch(() => {
            routes.delete(handle);
          });
      })
    );
  }
  state.listeners.add(observe);
  return () => {
    closed = true;
    clear();
    state.listeners.delete(observe);
  };
}
