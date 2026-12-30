import { readSecret } from '../secrets.ts';
import { devPush } from './dev-push.ts';
import type { AlertTransport } from './alerts.ts';
import { memory } from '@uuli/memory';
import type { AccessChoice } from '@uuli/contract';
import type { Direct, Peer, RemoteClient, Status } from '@uuli/remote-protocol';
import { z } from 'zod';
import { desktopDev, macDesktop, worktreeDesktop } from '../homes.ts';
import { record } from '../diagnostics.ts';
import { desktopBridge } from './bridge.ts';
import { terminalLaunch } from './workbench-terminal.ts';
import { assertActive, phoneLedger } from './ledger.ts';
import {
  developmentRelay,
  disconnectPhones,
  lifetime as directLife,
  relayLifetime,
  relayTarget,
  stopConnection,
  phoneSettings as directSettings
} from './lifetime.ts';
import { keychain, pushKeychain } from './storage.ts';

const permission = z.enum(['relay', 'prefer-direct', 'direct', 'off']);
const preferences = z.object({
  profile: z.uuid().optional(),
  mode: permission.default('off'),
  offlineDrops: z.boolean().default(false),
  dismissed: z.boolean().default(false),
  revoking: z.array(z.uuid()).max(32).default([])
});
type Preferences = z.output<typeof preferences>;
const deviceId = z.uuid();
const pairedActions = [
  z.strictObject({ action: z.literal('offer') }),
  z.strictObject({ action: z.literal('confirm'), deviceId, code: z.string().regex(/^\d{6}$/) }),
  z.strictObject({ action: z.literal('reject') }),
  z.strictObject({ action: z.literal('dismiss') }),
  z.strictObject({ action: z.literal('revoke'), deviceId })
] as const;
const directChoice = z.discriminatedUnion('action', [
  ...pairedActions,
  z.strictObject({
    action: z.literal('configure'),
    mode: z.enum(['off', 'direct']),
    offlineDrops: z.literal(false)
  })
]);
const relayChoice = z.discriminatedUnion('action', [
  ...pairedActions,
  z.strictObject({
    action: z.literal('configure'),
    mode: z.enum(['off', 'relay']),
    offlineDrops: z.literal(false)
  }),
  z.strictObject({ action: z.literal('status') }),
  z.strictObject({ action: z.literal('email'), email: z.string().trim().max(254).pipe(z.email()) }),
  z.strictObject({
    action: z.literal('verify'),
    email: z.string().trim().max(254).pipe(z.email()),
    code: z.string().regex(/^\d{6}$/)
  })
]);
export const choice = z.union([
  directChoice,
  z.strictObject({ action: z.enum(['staging', 'relay']), command: relayChoice })
]);
type Choice = z.output<typeof relayChoice> | z.output<typeof directChoice>;

export const supported = () => macDesktop() || worktreeDesktop();
function connection(hosted: boolean, lifetime: typeof directLife, phoneSettings: string) {
  const forgetTerminal = (id: string) =>
    terminalLaunch.forget((hosted ? 'relay:' : 'direct:') + id);
  const instance = desktopDev() ? 'Uuli Dev' : 'Uuli';

  let running:
    | { client: RemoteClient; bridge?: ReturnType<typeof desktopBridge>; direct?: Direct }
    | undefined;
  let latest: Status | undefined;
  let failed = false;
  let pending = Promise.resolve();
  const blocked = new Set<string>();

  async function settings() {
    const saved = await (await memory()).getSetting(phoneSettings);
    return preferences.parse(saved ?? {});
  }
  function serialize<T>(work: () => Promise<T>) {
    const epoch = lifetime.epoch;
    const next = pending.then(() => {
      if (epoch !== lifetime.epoch) throw Error();
      return work();
    });
    pending = next.then(
      () => {},
      () => {}
    );
    return next;
  }

  function endpoints(): { authUrl?: string; relayUrl?: string } {
    if (hosted) {
      if (!relayTarget) throw Error();
      return relayTarget.options;
    }
    if (!import.meta.env?.DEV || !macDesktop()) return {};
    return developmentRelay(process.env)?.options ?? {};
  }

  async function connect(prefs: Preferences, epoch: number) {
    if (prefs.mode !== 'off' && prefs.mode !== (hosted ? 'relay' : 'direct'))
      throw Error('Invalid connection');
    const active = () => lifetime.epoch === epoch && !lifetime.sleeping;
    if (!supported() || !active() || !prefs.profile || running || lifetime.shutdown) return;
    let listener: { direct: Direct; close: () => void; forget: (peer: Peer) => void } | undefined;
    let client: RemoteClient | undefined;
    let bridge: ReturnType<typeof desktopBridge> | undefined;
    const cleanup = () => {
      running = undefined;
      bridge?.close();
      client?.stop();
      listener?.close();
      failed = false;
    };
    lifetime.shutdown = cleanup;
    try {
      await assertActive(active);
      const [{ RemoteClient }, { desktopIO, listenDirect }, tail] = await Promise.all([
        import('@uuli/remote-protocol'),
        import('./network.ts'),
        import.meta.env?.DEV &&
        desktopDev() &&
        process.platform === 'darwin' &&
        (!hosted || relayTarget?.action === 'staging')
          ? import('./relay-tail.ts')
          : undefined
      ]);
      await assertActive(active);
      const monitor = tail?.relayTail(
        desktopIO,
        (...args) => {
          if (!bridge) throw Error();
          return bridge.action(...args);
        },
        undefined,
        hosted ? 'Relay' : 'Tailscale'
      );
      const { profile } = prefs;
      const identity = keychain('state', profile);
      const certificate = keychain('tls', profile);
      const hosts = endpoints();
      const transfer = phoneLedger(() => active() && prefs.mode !== 'off', hosts);
      if (prefs.mode === 'direct') {
        listener = await listenDirect({
          ...certificate,
          record: transfer,
          active,
          allowLan: false,
          accept(socket) {
            if (!client || !active()) throw Error();
            return client.accept(socket);
          }
        });
      }
      await assertActive(active);
      const paired = (peer?: Peer) =>
        active() &&
        (!peer ||
          !!client
            ?.status()
            .peers.some(
              (p) =>
                p.deviceId === peer.deviceId &&
                p.identityPubKey === peer.identityPubKey &&
                p.dhPubKey === peer.dhPubKey
            ));
      blocked.clear();
      for (const id of prefs.revoking) blocked.add(id);
      if (prefs.mode !== 'off') {
        const fallback: AlertTransport | undefined =
          hosted && relayTarget?.action === 'staging' && prefs.mode === 'relay'
            ? {
                peers: () => client?.status().peers.filter((p) => !blocked.has(p.deviceId)) ?? [],
                send: async (id, kind, route) => {
                  if (!client || !active() || blocked.has(id)) throw Error();
                  await client.wake(id, kind, route);
                }
              }
            : undefined;
        const sender =
          import.meta.env?.DEV && desktopDev() && hosted && fallback
            ? await readSecret({ service: 'ai.uuli.remote.dev', account: 'sandbox-push' }).catch(
                () => null
              )
            : undefined;
        const pushLedger = phoneLedger(() => active() && prefs.mode !== 'off', { devPush: true });
        const alerts =
          typeof sender === 'string' && /^[a-f0-9]{64}$/.test(sender)
            ? devPush(
                () =>
                  client?.status().peers.filter((p) => paired(p) && !blocked.has(p.deviceId)) ?? [],
                async (body, valid) => {
                  await pushLedger('push', body.byteLength, 'relay', async () => {
                    if (!valid()) throw Error();
                    await desktopIO.request('https://uuli-push-dev.uuli.workers.dev/v1/status', {
                      method: 'POST',
                      token: sender,
                      body
                    });
                  });
                },
                fallback,
                pushKeychain(profile),
                monitor?.trace
              )
            : fallback;
        bridge = desktopBridge(
          (peer) => paired(peer) && (!peer || !blocked.has(peer.deviceId)),
          async () => {},
          alerts,
          hosted ? 'relay' : 'direct'
        );
      }
      client = new RemoteClient({
        ...hosts,
        ...identity,
        active,
        kind: 'desktop',
        label: instance,
        ...(monitor && bridge
          ? { io: monitor.io, action: monitor.action }
          : { io: desktopIO, action: bridge?.action }),
        mode: prefs.mode,
        direct: listener?.direct,
        offlineDrops: false,
        record: transfer,
        changed(status) {
          if (!active()) return;
          for (const old of latest?.peers ?? []) {
            const peer = status.peers.find((p) => p.deviceId === old.deviceId);
            if (!peer) {
              void forgetTerminal(old.deviceId).catch(() =>
                record('phone.action', { operation: 'revoke', outcome: 'failed' }, 'warn')
              );
              listener?.forget(old);
              bridge?.forget(old.deviceId);
            } else if (!peer.connected) bridge?.unsubscribe(old.deviceId);
          }
          latest = status;
        }
      });
      await client.start();
      // A failed Keychain write must never restore a phone the user revoked.
      for (const id of prefs.revoking) {
        await assertActive(active);
        if (client.status().peers.some((peer) => peer.deviceId === id))
          await client.revoke(id, { allowPending: true });
      }
      if (prefs.revoking.length && active()) {
        await (await memory()).mergeSetting(phoneSettings, { revoking: [] });
        blocked.clear();
      }
      await assertActive(active);
      latest = client.status();
      bridge?.resumeAlerts();
      running = { client, bridge, direct: listener?.direct };
      failed = false;
      record('phone.action', { operation: 'start', outcome: 'ok' });
    } catch {
      cleanup();
      if (active()) {
        failed = true;
        lifetime.shutdown = undefined;
        record('phone.action', { operation: 'start', outcome: 'failed' }, 'warn');
      }
      throw Error('Phone connection unavailable');
    }
  }

  function resumePhones() {
    if (!supported()) return Promise.resolve();
    return serialize(async () => {
      const epoch = lifetime.epoch;
      const prefs = await settings();
      if (!prefs.profile) return;
      const access = await (await memory()).getSetting<AccessChoice>('access');
      if (!access || access.privateMode || lifetime.sleeping || lifetime.epoch !== epoch) return;
      clearTimeout(lifetime.retry);
      lifetime.retry = undefined;
      try {
        await connect(prefs, epoch);
        lifetime.failures = 0;
      } catch (error) {
        if (epoch === lifetime.epoch && !lifetime.sleeping && prefs.mode !== 'off') {
          const delays = [2000, 5000, 15000, 30000, 60000];
          const index = Math.min(lifetime.failures ?? 0, delays.length - 1);
          lifetime.failures = index + 1;
          lifetime.retry = setTimeout(() => {
            if (epoch === lifetime.epoch) void resumePhones().catch(() => {});
          }, delays[index]);
          lifetime.retry.unref();
        }
        throw error;
      }
    });
  }
  async function devices() {
    const mem = await memory();
    const [prefs, access] = await Promise.all([settings(), mem.getSetting<AccessChoice>('access')]);
    const paused = !access || !!access.privateMode || lifetime.sleeping;
    const status = running?.client.status();
    return {
      mode: prefs.mode,
      offlineDrops: prefs.offlineDrops,
      dismissed: prefs.dismissed,
      paused,
      available: supported(),
      relayKind: relayTarget?.action,
      instance,
      failed: failed || !!status?.error,
      relayOnline: !!status?.relayOnline,
      directAvailable: !!running?.direct,
      signedIn: prefs.mode !== 'off' && !!status?.signedIn,
      localDev: phoneSettings === 'phone-link-local',
      pairingLimit: running?.client.pairingFull ? running.client.pairingLimit : undefined,
      pending: status?.pending,
      peers:
        (status ?? latest)?.peers
          .filter((p) => !blocked.has(p.deviceId))
          .map(({ deviceId, label, connected, lastSeenAt, transport }) => ({
            deviceId,
            label,
            lastSeenAt,
            transport,
            connected: !!status && connected
          })) ?? []
    };
  }

  function change(input: Choice) {
    if (input.action === 'configure') stopConnection(lifetime);
    return serialize(async () => {
      const epoch = lifetime.epoch;
      const active = () => lifetime.epoch === epoch && !lifetime.sleeping;
      const mem = await memory();
      if (input.action === 'status') return devices();
      if (input.action === 'dismiss') {
        await mem.mergeSetting(phoneSettings, { dismissed: true });
        return devices();
      }
      if (!supported()) throw Error();
      if (input.action === 'configure') {
        const { mode } = input;
        if (mode !== 'off') await assertActive(active);
        const saved = await settings();
        const prefs = {
          ...saved,
          profile: saved.profile ?? crypto.randomUUID(),
          mode,
          offlineDrops: false
        };
        if (!active()) throw Error();
        await mem.setSetting(phoneSettings, prefs);
        if (mode !== 'off' || !(await mem.getSetting<AccessChoice>('access'))?.privateMode)
          await connect(prefs, epoch);
        return devices();
      }
      await assertActive(active);
      if (input.action === 'revoke' && !running) {
        const saved = await settings();
        if (saved.mode === 'off') await connect(saved, epoch);
      }
      const current = running;
      if (!current || !active()) throw Error();
      const { client } = current;
      if (client.status().mode === 'off' && input.action !== 'revoke') throw Error();
      if (input.action === 'email' || input.action === 'verify') {
        if (!hosted || client.status().mode !== 'relay' || client.status().signedIn) throw Error();
        if (input.action === 'email') await client.requestEmail(input.email);
        else await client.signIn(input.email, input.code);
        await assertActive(active);
        return devices();
      }
      const operation = input.action === 'revoke' ? 'revoke' : 'pair';
      let qr: string | undefined;
      try {
        switch (input.action) {
          case 'offer': {
            if (client.pairingFull) return { ...(await devices()), qr: undefined };
            if (hosted && !client.status().relayOnline) throw Error();
            const qrcode = await import('qrcode');
            qr = await qrcode.default.toDataURL(client.offer(), {
              width: 480,
              margin: 4,
              errorCorrectionLevel: 'M'
            });
            break;
          }
          case 'confirm': {
            const ask = client.status().pending;
            if (
              blocked.has(input.deviceId) ||
              !ask ||
              ask.deviceId !== input.deviceId ||
              ask.code !== input.code
            )
              throw Error();
            await forgetTerminal(input.deviceId);
            await assertActive(active);
            await client.confirm(input.deviceId);
            blocked.delete(input.deviceId);
            await mem.mergeSetting(phoneSettings, { dismissed: true });
            break;
          }
          case 'reject':
            client.reject();
            break;
          case 'revoke':
            if (!client.status().peers.some((peer) => peer.deviceId === input.deviceId))
              throw Error();
            blocked.add(input.deviceId);
            current.bridge?.forget(input.deviceId);
            try {
              await mem.mergeSetting(phoneSettings, { revoking: [...blocked] });
              await forgetTerminal(input.deviceId);
              await client.revoke(input.deviceId);
              blocked.delete(input.deviceId);
              await mem.mergeSetting(phoneSettings, { revoking: [...blocked] });
            } catch {
              if (active()) {
                stopConnection(lifetime);
                failed = true;
              }
              throw Error();
            }
            break;
        }
        if (!active()) throw Error();
        latest = client.status();
        record('phone.action', { operation, outcome: 'ok' });
        return { ...(await devices()), qr };
      } catch {
        record('phone.action', { operation, outcome: 'failed' }, 'warn');
        throw Error('Could not complete phone setup');
      }
    });
  }

  // Polling the tray must never start a connection or refresh pairing credentials.
  const connected = () =>
    !!running?.client.status().peers.some((p) => p.connected && !blocked.has(p.deviceId));
  function terminalPeers() {
    if (lifetime.sleeping) return [];
    return (running?.client.status().peers ?? [])
      .filter((p) => !blocked.has(p.deviceId))
      .map((p) => ({
        key: (hosted ? 'relay:' : 'direct:') + p.deviceId,
        identity: p.identityPubKey,
        label:
          p.label
            .replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '')
            .trim()
            .slice(0, 48) +
          ' · ' +
          (hosted ? 'Relay' : 'Direct') +
          ' · ' +
          p.deviceId.slice(-6),
        connected: p.connected
      }));
  }
  function alertPeers() {
    return lifetime.sleeping
      ? []
      : (running?.client.status().peers ?? []).filter((p) => !blocked.has(p.deviceId));
  }
  return { resumePhones, change, devices, connected, terminalPeers, alertPeers };
}

const direct = connection(false, directLife, directSettings);
const relay = relayTarget && connection(true, relayLifetime, relayTarget.profile);
export const devices = direct.devices;
export const pairedAlertPhones = () => relay?.alertPeers() ?? [];
export const connectedPhones = () => direct.connected() || !!relay?.connected();
export const pairedTerminalPhones = () => [
  ...direct.terminalPeers(),
  ...(relay?.terminalPeers() ?? [])
];
export function change(input: z.output<typeof choice>) {
  const parsed = choice.parse(input);
  if (!('command' in parsed)) return direct.change(parsed);
  if (!relay || parsed.action !== relayTarget?.action) return Promise.reject(Error());
  return relay.change(parsed.command);
}
export async function resumePhones() {
  await Promise.all([direct.resumePhones(), relay?.resumePhones()]);
}
export function power(state: 'sleep' | 'wake') {
  directLife.sleeping = relayLifetime.sleeping = state === 'sleep';
  disconnectPhones();
  if (state === 'wake') void resumePhones().catch(() => {});
}
