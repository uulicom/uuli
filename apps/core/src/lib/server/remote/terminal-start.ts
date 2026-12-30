import { createHash, createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto';
import { z } from 'zod';
import { memory } from '@uuli/memory';
import type { TerminalAction, TerminalSnapshot } from '@uuli/remote-protocol';
import { record } from '../diagnostics.ts';
import { effectiveSession } from '../live/mode.ts';
import { terminalGrant } from '../sign-in.ts';
import type { Share, Device } from './workbench-terminal.ts';

const id = z.uuid();
const challenge = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const launchActions = [
  z.strictObject({ type: z.literal('terminal.challenge'), chatId: id }),
  z.strictObject({
    type: z.literal('terminal.start'),
    chatId: id,
    challenge,
    publicKey: z.string().length(88).base64(),
    signature: z.string().min(12).max(96).base64()
  }),
  z.strictObject({ type: z.literal('terminal.cancel'), chatId: id, challenge })
] as const;
export const startActions = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('decide'), id, allow: z.boolean() }),
  z.strictObject({ action: z.literal('claim'), id }),
  z.strictObject({ action: z.literal('grant'), id }),
  z.strictObject({
    action: z.literal('attach'),
    id,
    pty: z.string().regex(/^[a-f0-9]{64}$/),
    title: z.string().min(1).max(96),
    cols: z.int().min(1).max(1000),
    rows: z.int().min(1).max(1000),
    alive: z.literal(true)
  }),
  z.strictObject({ action: z.literal('fail'), id }),
  z.strictObject({ action: z.literal('revoke'), id })
]);

type Start = Extract<TerminalAction, { type: 'terminal.start' }>;
type PhoneAction = Extract<
  TerminalAction,
  { type: 'terminal.start' | 'terminal.challenge' | 'terminal.cancel' }
>;
type Request = {
  id: string;
  device: string;
  identity: string;
  chat: string;
  session: string;
  checkout: string;
  challenge: string;
  expires: number;
  active: () => boolean;
  state: 'challenge' | 'checking' | 'pending' | 'starting' | 'claimed' | 'denied' | 'unavailable';
  fingerprint?: string;
};
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);
const permission = z.strictObject({
  id,
  device: z.string().max(64),
  identity: fingerprint,
  fingerprint
});
type Permission = z.infer<typeof permission>;
const setting = 'phone-terminal-permissions';

// Store permission fingerprints only. The signing key stays on the phone.
export const terminalPermissions = {
  async read() {
    return permission.array().parse((await (await memory()).getSetting(setting)) ?? []);
  },
  async write(rows: Permission[]) {
    await (await memory()).setSetting(setting, rows);
  },
  async session(chat: string) {
    return (await effectiveSession(chat))?.id ?? '';
  },
  grant(checkout: string, phoneStart: string) {
    return terminalGrant({ ...JSON.parse(checkout), phoneStart });
  }
};

function check(ok: unknown): asserts ok {
  if (!ok) throw Error('Terminal start unavailable');
}

function verified(a: Start) {
  const bytes = Buffer.from(a.publicKey, 'base64');
  check(bytes.length === 65 && bytes[0] === 4 && bytes.toString('base64') === a.publicKey);
  const key = createPublicKey({
    format: 'jwk',
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: bytes.subarray(1, 33).toString('base64url'),
      y: bytes.subarray(33).toString('base64url')
    }
  });
  check(
    verify(
      'sha256',
      Buffer.from('Uuli terminal start v1\n' + a.challenge),
      key,
      Buffer.from(a.signature, 'base64')
    )
  );
  return hash(a.publicKey);
}

// Pending requests, challenges and native links never survive a restart.
export function terminalStarts(
  shares: Map<string, Share>,
  scope: (chat: string, session: string) => Promise<string | undefined>,
  now: () => number,
  stop: (s: Share) => void,
  release: (s: Share) => void,
  changed: (s: Share) => void,
  store = terminalPermissions
) {
  const requests = new Map<string, Request>();
  let version = 0;
  const waiting = new Set<() => void>();
  function notify() {
    version++;
    for (const wake of waiting) wake();
  }
  function remove(device: string) {
    if (requests.delete(device)) notify();
  }
  function disconnect(device?: string, chat?: string) {
    for (const req of requests.values())
      if ((!device || req.device === device) && (!chat || req.chat === chat)) remove(req.device);
  }
  function prune() {
    for (const req of requests.values()) {
      if (!req.active() || req.expires <= now()) remove(req.device);
    }
  }
  function current(req: Request) {
    prune();
    return requests.get(req.device) === req;
  }
  function set(req: Request, state: Request['state'], ttl: number) {
    check(current(req));
    req.state = state;
    req.expires = now() + ttl;
    notify();
  }

  // Serialize permission changes, including revocations when pairing is removed.
  let queue = Promise.resolve();
  function exclusive<T>(fn: () => Promise<T>) {
    const result = queue.then(fn);
    queue = result.then(
      () => {},
      () => {}
    );
    return result;
  }
  function revoke(device: string) {
    remove(device);
    for (const s of shares.values()) if (s.device === device && s.phoneStart) stop(s);
  }
  function forget(device: string) {
    revoke(device);
    return exclusive(async () => {
      const rows = await store.read();
      if (rows.some((p) => p.device === device)) {
        await store.write(rows.filter((p) => p.device !== device));
        notify();
      }
    });
  }
  function dedicated(device: string, identity: string, chat: string) {
    return Array.from(shares.values()).find(
      (s) =>
        s.phoneStart &&
        s.device === device &&
        s.identity === identity &&
        s.chat === chat &&
        s.tab.alive
    );
  }
  function state(device: string, identity: string, chat: string): Partial<TerminalSnapshot> {
    const req = requests.get(device);
    if (req?.chat === chat && req.identity === identity) {
      if (req.state === 'pending' || req.state === 'denied' || req.state === 'unavailable')
        return { launch: req.state };
      if (req.state !== 'challenge') return { launch: 'starting' };
    }
    const tab = dedicated(device, identity, chat)?.tab;
    return tab ? { launch: 'ready', launchTab: tab.id } : {};
  }
  function grantInput(s: Share, req: Request) {
    for (const other of shares.values()) if (other.device === req.device) release(other);
    s.attempt = req.challenge;
    s.awaitingRead = true;
    s.input = { grant: randomUUID(), seq: 1, expires: now() + 300_000, seen: now() };
    changed(s);
    remove(req.device);
  }
  async function valid(req: Request) {
    check(current(req));
    const saved = await scope(req.chat, req.session);
    check(current(req) && saved === req.checkout);
  }
  async function begin(req: Request) {
    await valid(req);
    const s = dedicated(req.device, req.identity, req.chat);
    if (s) {
      check(s.checkout === req.checkout && !s.job);
      grantInput(s, req);
    } else if (shares.size >= 3) set(req, 'unavailable', 15000);
    else set(req, 'starting', 20000);
  }

  async function phone(
    a: PhoneAction,
    device: string,
    active: () => boolean,
    identity: string
  ): Promise<TerminalSnapshot> {
    const chat = a.chatId;
    const req = requests.get(device);
    if (a.type === 'terminal.cancel') {
      if (req?.chat === chat && req.identity === identity && req.challenge === a.challenge)
        remove(device);
      const s = dedicated(device, identity, chat);
      if (s?.attempt === a.challenge) release(s);
      return { tabs: [] };
    }
    if (a.type === 'terminal.challenge') {
      const session = await store.session(chat);
      const checkout = await scope(chat, session);
      check(active() && checkout && (requests.has(device) || requests.size < 32));
      const challenge = randomBytes(32).toString('base64url');
      requests.set(device, {
        id: randomUUID(),
        device,
        identity,
        active,
        chat,
        session,
        checkout,
        challenge,
        state: 'challenge',
        expires: now() + 60000
      });
      notify();
      return { tabs: [], challenge };
    }
    check(
      req &&
        current(req) &&
        req.chat === chat &&
        req.identity === identity &&
        req.challenge === a.challenge &&
        req.state === 'challenge'
    );
    // Consume before signature verification or any other async work.
    req.state = 'checking';
    try {
      req.fingerprint = verified(a);
      await exclusive(async () => {
        const pin = (await store.read()).find((p) => p.device === device);
        check(active());
        if (pin) {
          if (pin.identity !== hash(identity) || pin.fingerprint !== req.fingerprint)
            set(req, 'denied', 15000);
          else await begin(req);
        } else {
          await valid(req);
          set(req, 'pending', 60000);
        }
      });
      check(active());
      return { tabs: [], ...state(device, identity, chat) };
    } catch {
      if (current(req)) remove(device);
      throw Error('Terminal start refused');
    }
  }

  async function list(last: number | undefined, devices: () => Device[], signal?: AbortSignal) {
    prune();
    if (last === version && !signal?.aborted && waiting.size < 4) {
      await new Promise<void>((resolve) => {
        const wake = () => {
          clearTimeout(timer);
          waiting.delete(wake);
          signal?.removeEventListener('abort', wake);
          resolve();
        };
        const timer = setTimeout(wake, requests.size ? 8000 : 25000);
        waiting.add(wake);
        signal?.addEventListener('abort', wake, { once: true });
      });
    }
    const rows = await store.read();
    prune();
    const peers = devices();
    const pending = [],
      starts = [];
    for (const req of requests.values()) {
      const peer = peers.find(
        (p) => p.key === req.device && p.identity === req.identity && p.connected
      );
      if (!peer) continue;
      const { id, chat, session } = req;
      if (req.state === 'pending') pending.push({ id, label: peer.label });
      if (req.state === 'starting') starts.push({ id, chat, session, label: peer.label });
    }
    const enabled = rows.map((p) => {
      const peer = peers.find((d) => d.key === p.device && hash(d.identity) === p.identity);
      return {
        id: p.id,
        label:
          peer?.label ??
          (p.device.startsWith('direct:') ? 'Direct' : 'Relay') + ' · ' + p.device.slice(-6)
      };
    });
    return { version, paired: !!peers.length, requests: pending, starts, enabled };
  }
  function action(a: z.infer<typeof startActions>, devices: () => Device[]) {
    return exclusive(async () => {
      prune();
      const rows = await store.read();
      if (a.action === 'revoke') {
        const pin = rows.find((p) => p.id === a.id);
        check(pin);
        revoke(pin.device);
        await store.write(rows.filter((p) => p.id !== a.id));
        notify();
        record('phone.action', { operation: 'revoke', outcome: 'ok' });
        return {};
      }
      const connected = (r: { device: string; identity: string }) =>
        devices().some((d) => d.connected && d.key === r.device && d.identity === r.identity);
      if (a.action === 'grant') {
        const s = Array.from(shares.values()).find((s) => s.phoneStart === a.id);
        if (s) {
          check((await scope(s.chat, s.session)) === s.checkout);
          check(
            shares.get(s.link) === s &&
              now() < s.expires &&
              devices().some((d) => d.key === s.device && d.identity === s.identity) &&
              rows.some((p) => p.device === s.device && p.identity === hash(s.identity))
          );
          const grant = store.grant(s.checkout, a.id);
          check(grant);
          return grant;
        }
      }
      const req = Array.from(requests.values()).find((r) => r.id === a.id);
      check(req && req.fingerprint);
      if (a.action === 'fail') {
        check(req.state === 'claimed');
        set(req, 'unavailable', 15000);
        record('phone.action', { operation: 'session', outcome: 'failed' }, 'warn');
        return {};
      }
      await valid(req);
      check(connected(req));
      const pin = rows.find((p) => p.device === req.device);
      if (a.action === 'decide') {
        check(req.state === 'pending' && !pin);
        if (a.allow) {
          const saved = {
            id: randomUUID(),
            device: req.device,
            identity: hash(req.identity),
            fingerprint: req.fingerprint
          };
          await store.write([...rows, saved]);
          if (!current(req) || !connected(req)) {
            await store.write(rows);
            throw Error('Request ended');
          }
          await begin(req);
        } else set(req, 'denied', 15000);
        record('phone.action', { operation: 'approval', outcome: a.allow ? 'ok' : 'blocked' });
        return {};
      }
      check(pin && pin.identity === hash(req.identity) && pin.fingerprint === req.fingerprint);
      if (a.action === 'claim') {
        check(req.state === 'starting' && shares.size < 3);
        set(req, 'claimed', Math.min(req.expires - now(), 10000));
        return { chat: req.chat, session: req.session, until: req.expires };
      }
      check(req.state === 'claimed');
      if (a.action === 'grant') {
        const grant = store.grant(req.checkout, a.id);
        check(grant);
        return grant;
      }
      check(shares.size < 3 && !Array.from(shares.values()).some((s) => s.pty === a.pty));
      const { chat, device, identity, session, checkout } = req;
      const { pty, title, cols, rows: height, alive } = a;
      const link = randomUUID();
      const share: Share = {
        link,
        device,
        identity,
        chat,
        checkout,
        session,
        pty,
        tab: { id: randomUUID(), title, cols, rows: height, alive },
        phoneStart: a.id,
        expires: now() + 30 * 60_000,
        seen: now(),
        version: 0
      };
      shares.set(link, share);
      grantInput(share, req);
      record('phone.action', { operation: 'session', outcome: 'ok' });
      return { link };
    });
  }
  return { phone, list, action, state, prune, disconnect, forget };
}
