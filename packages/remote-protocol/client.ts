import * as etsi from './etsi.ts';
import {
  box,
  invitationBox,
  openInvitation,
  b64,
  random,
  openDrop,
  sealDrop,
  bytes,
  check,
  DAY,
  digest,
  encode,
  generate,
  identity,
  readFrame,
  sas,
  sign,
  TTL,
  unbox,
  uuid,
  verify,
  verifyRequest,
  type Frame,
  type Session,
  type Signed,
  type Request
} from './crypto.ts';
import { answer, initiate, offer, scan } from './handshake.ts';
import { UploadInterrupted } from './api.ts';
import { Relay, type Stored } from './relay.ts';
import type {
  Action,
  Handlers,
  Media,
  Peer,
  Progress,
  RemoteOptions,
  Result,
  Socket,
  Status,
  UploadProgress,
  Transport
} from './api.ts';

type Lease = { socketId: string; expiresAt: number; offline?: boolean };
type Link = {
  lease?: Lease;
  stable?: ReturnType<typeof setTimeout>;
  renewal?: ReturnType<typeof setTimeout>;
  fallback?: ReturnType<typeof setTimeout>;
  synced?: boolean;
  via: Transport;
  socket: Socket;
  outgoing: Promise<void>;
  closed: boolean;
};
type Channel = { channel: Session; peer: Peer; link: Link; grant?: string; parts?: boolean };
type Trial = Channel & {
  offlineKey?: string;
  hello?: string;
  commit?: string;
  expiresAt: number;
  code?: string;
};
type Packet =
  | { type: 'proof'; reveal: string }
  | { type: 'ready'; offlineKey?: string; grant?: string; parts?: boolean }
  | { type: 'request'; signed: Signed }
  | { type: 'progress'; progress: Progress }
  | { type: 'response'; nonce: string; result?: Result };
type Opening = { type: 'hello' | 'reply' | 'online'; signed: Signed };
type Call = { channel: Session; finish: (value?: Result) => void };

export class RemoteClient {
  private options: RemoteOptions;
  private state!: Stored;
  private relay!: Relay;
  private running = false;
  private stopped = false;
  private online?: Link;
  private links = new Set<Link>();
  private channels = new Map<string, Channel>();
  private offers = new Map<string, ReturnType<typeof initiate> & { link: Link }>();
  private trials = new Map<string, Trial>();
  private calls = new Map<string, Call>();
  private seen = new Map<string, number>();
  private greeted = new Map<string, number>();
  private invitation?: ReturnType<typeof offer>;
  private lastSeen = new Map<string, number>();
  private saving = Promise.resolve();
  private connecting?: Promise<Link>;
  private reconnect?: ReturnType<typeof setTimeout>;
  private expiry?: ReturnType<typeof setTimeout>;
  private failures = 0;
  private fault?: string;
  constructor(options: RemoteOptions) {
    this.options = options;
  }
  private get mobile() {
    return this.options.kind === 'mobile';
  }
  private get me() {
    return {
      ...identity(this.state.keys, this.state.id, this.options.label),
      direct: this.options.direct
    };
  }
  private active = () =>
    this.running &&
    !this.stopped &&
    this.options.mode !== 'off' &&
    (this.options.active?.() ?? true);
  private save = () => {
    const snapshot = JSON.stringify(this.state);
    const saving = this.saving.then(() => {
      check(!this.stopped && (this.options.active?.() ?? true));
      return this.options.save(snapshot);
    });
    this.saving = saving.catch(() => {});
    return saving;
  };
  private peer(id: string) {
    return this.state.peers.find((p) => p.deviceId === id);
  }
  private notify() {
    this.options.changed(this.status());
  }
  status(): Status {
    const trial = [...this.trials.values()].find((t) => t.code && t.expiresAt > Date.now());
    return {
      deviceId: this.state?.id ?? '',
      mode: this.options.mode,
      signedIn: Boolean(this.state?.credentials && !this.relay?.needsLogin),
      relayOnline: Boolean(this.online),
      error: this.fault,
      peers: (this.state?.peers ?? []).map((peer) => ({
        ...peer,
        connected: this.channels.has(peer.deviceId),
        transport: this.channels.get(peer.deviceId)?.link.via,
        lastSeenAt: this.lastSeen.get(peer.deviceId)
      })),
      pending: trial
        ? { deviceId: trial.peer.deviceId, label: trial.peer.label, code: trial.code! }
        : undefined
    };
  }
  async start() {
    check(!this.running && !this.stopped);
    const saved = await this.options.load();
    const prior: Stored | undefined = saved ? JSON.parse(saved) : undefined;
    // A classical peer record has no authenticated binding to a v4 key.
    const reuse = prior?.keys.dsaSeed && prior.keys.kemSeed;
    this.state =
      prior && reuse
        ? prior
        : {
            keys: generate(await this.options.generateIdentity?.()),
            id: crypto.randomUUID(),
            peers: [],
            receipts: {}
          };
    uuid(this.state.id);
    if (!this.mobile && this.options.offlineDrops && !this.state.etsiOfflineSeed) {
      this.state.etsiOfflineSeed = random(etsi.seedSize);
      await this.save();
    } else if (!reuse) await this.save();
    this.relay = new Relay(this.options, this.state, this.active, this.save);
    this.running = true;
    this.notify();
    if (this.active()) await this.resume();
  }
  stop() {
    this.stopped = true;
    this.running = false;
    clearTimeout(this.reconnect);
    clearTimeout(this.expiry);
    for (const link of this.links) this.close(link);
    for (const offer of this.offers.values()) offer.destroy();
    this.offers.clear();
    for (const trial of this.trials.values()) trial.channel.close();
    this.trials.clear();
    this.invitation = undefined;
    this.notify();
  }
  private schedule() {
    if (!this.active() || this.reconnect || this.relay.needsLogin) return;
    const wait = Math.min(30000, 750 * 2 ** Math.min(6, this.failures++));
    this.reconnect = setTimeout(
      () => {
        this.reconnect = undefined;
        void this.resume();
      },
      Math.round(wait * (0.8 + Math.random() * 0.4))
    );
  }
  private async resume() {
    if (!this.active()) return;
    try {
      if (this.mobile && this.state.peers.length) {
        for (const peer of this.state.peers) {
          if (!this.channels.has(peer.deviceId)) await this.begin(peer);
        }
      } else if (this.relay.enabled && this.state.credentials) await this.connectRelay();
    } catch {
      this.fault = this.relay.needsLogin
        ? 'Sign in to reconnect.'
        : 'Could not connect. Trying again.';
      this.notify();
      this.schedule();
    }
  }
  private close(link: Link) {
    if (link.closed) return;
    link.closed = true;
    clearTimeout(link.stable);
    clearTimeout(link.renewal);
    clearTimeout(link.fallback);
    this.links.delete(link);
    if (link === this.online) this.online = undefined;
    for (const [id, c] of this.channels) if (c.link === link) this.forget(id);
    for (const [id, c] of this.trials) if (c.link === link) this.discard(id);
    for (const [id, c] of this.offers) if (c.link === link) this.discard(id);
    link.socket?.close();
    this.notify();
    this.schedule();
  }
  private forget(id: string) {
    const current = this.channels.get(id);
    if (current) {
      this.channels.delete(id);
      current.channel.close();
      for (const call of this.calls.values()) if (call.channel === current.channel) call.finish();
    }
  }
  private discard(id: string) {
    this.trials.get(id)?.channel.close();
    this.trials.delete(id);
    this.offers.get(id)?.destroy();
    this.offers.delete(id);
  }
  private handlers(link: Link): Handlers {
    return {
      closed: () => this.close(link),
      message: (raw) => {
        if (!link.closed && this.active()) {
          try {
            if (link.via === 'relay' && raw.length <= 128) {
              const hint = JSON.parse(raw);
              if (hint.type === 'lease' && !link.lease) {
                uuid(hint.socketId);
                check(
                  Number.isSafeInteger(hint.expiresAt) &&
                    hint.expiresAt === this.state.credentials?.expiresAt
                );
                link.lease = {
                  socketId: hint.socketId,
                  expiresAt: hint.expiresAt,
                  offline: typeof hint.offline === 'boolean' ? hint.offline : undefined
                };
                if (link === this.online) this.watchLease(link, link.lease);
                return;
              }
              if (hint.type === 'offline') {
                const id = hint.deviceId;
                uuid(id);
                if (this.channels.get(id)?.link === link) this.forget(id);
                if (this.trials.get(id)?.link === link) this.discard(id);
                this.notify();
                return;
              }
            }
            this.receive(link, readFrame(raw));
          } catch {
            /* Ignore unauthenticated input. */
          }
        }
      }
    };
  }
  accept(socket: Socket) {
    check(
      this.active() &&
        !this.mobile &&
        (this.options.mode === 'direct' || this.options.mode === 'prefer-direct')
    );
    const link: Link = { via: 'direct', socket, closed: false, outgoing: Promise.resolve() };
    this.links.add(link);
    return this.handlers(link);
  }
  private async connect(via: Transport, peer?: Peer) {
    const direct = peer?.direct;
    const token = via === 'relay' ? await this.relay.token() : undefined;
    if (via === 'direct') check(direct && this.options.mode !== 'relay');
    const url = (direct?.url ?? this.relay.host).replace(/^http/, 'ws') + '/v1/socket';
    const link: Link = { via, closed: false, outgoing: Promise.resolve(), socket: undefined! };
    let timedOut = false;
    const open = this.relay.transfer('session', 0, via, async () => {
      const socket = await this.options.io.connect(
        url,
        { token, pin: direct?.pin },
        this.handlers(link)
      );
      if (!this.active() || timedOut || link.closed) {
        socket.close();
        throw Error('Connection closed.');
      }
      return socket;
    });
    if (direct) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          reject(Error('Direct connection timed out.'));
        }, 1500);
      });
      try {
        link.socket = await Promise.race([open, timeout]);
      } finally {
        clearTimeout(timer);
      }
    } else link.socket = await open;
    check(!link.closed && this.active());
    this.links.add(link);
    this.fault = undefined;
    // An open socket can still be rejected immediately by the relay.
    link.stable = setTimeout(() => {
      if (this.active() && !link.closed) this.failures = 0;
    }, 15000);
    return link;
  }
  private reconcile(link: Link, offline?: boolean) {
    if (this.mobile || link.synced || link.closed || this.online !== link || !this.active()) return;
    link.synced = true;
    void this.syncRevocations().catch(() => {
      if (this.online !== link) return;
      this.fault = 'Phone access was removed locally. Relay revocation is pending.';
      this.notify();
    });
    void this.syncDrops(offline).catch(() => {
      if (this.online !== link) return;
      this.fault = 'Could not sync offline messages.';
      this.notify();
    });
  }
  private watchLease(link: Link, lease: Lease) {
    clearTimeout(link.fallback);
    this.reconcile(link, lease.offline);
    // Use the normal refresh path inside its 30-second window. The hub still enforces expiry.
    link.renewal = setTimeout(
      () => {
        if (!this.active() || this.online !== link || link.closed) return;
        void this.renew(link, lease).catch(() => {
          if (this.online === link) this.close(link);
        });
      },
      Math.max(0, lease.expiresAt - Date.now() - 25000)
    );
  }
  private async renew(link: Link, lease: Lease) {
    const { expiresAt, offline } = await this.relay.api<{ expiresAt: number; offline?: boolean }>(
      'renew',
      {
        socketId: lease.socketId
      }
    );
    if (!this.active() || link.closed || this.online !== link) return;
    check(expiresAt === this.state.credentials?.expiresAt && expiresAt > lease.expiresAt);
    lease.expiresAt = expiresAt;
    lease.offline = offline;
    link.synced = false;
    this.watchLease(link, lease);
  }
  private async connectRelay() {
    if (this.online) return this.online;
    this.connecting ??= this.connect('relay')
      .then(async (link) => {
        this.online = link;
        if (link.lease) this.watchLease(link, link.lease);
        // Older relays send no lease. Keep their initial preference sync and expiry reconnect.
        else if (!this.mobile) link.fallback = setTimeout(() => this.reconcile(link), 250);
        this.notify();
        if (!this.mobile) {
          for (const peer of this.state.peers) {
            const signed = sign(this.state.keys, 'online', { to: peer.deviceId, at: Date.now() });
            await this.write(link, box(this.state.id, peer, { type: 'online', signed }));
          }
        }
        return link;
      })
      .finally(() => {
        this.connecting = undefined;
      });
    return this.connecting;
  }
  private async route(peer: Peer) {
    if (peer.direct && this.options.mode !== 'relay') {
      try {
        return await this.connect('direct', peer);
      } catch {
        if (!this.relay.enabled) throw Error('Direct connection unavailable.');
      }
    }
    check(this.relay.enabled);
    return this.connectRelay();
  }
  private write(link: Link, frame: Frame, source?: Channel) {
    const raw = JSON.stringify(frame);
    const sending = link.outgoing.then(() =>
      this.relay.transfer('frame', raw.length, link.via, async () => {
        check(!link.closed);
        // Revocation or a fresh handshake can supersede a queued encrypted frame.
        if (
          source &&
          this.channels.get(frame.toDeviceId) !== source &&
          this.trials.get(frame.toDeviceId) !== source
        )
          return;
        link.socket.send(raw);
      })
    );
    link.outgoing = sending.catch(() => this.close(link));
    return sending;
  }
  private transmit(c: Channel, message: Packet) {
    return this.write(c.link, c.channel.encrypt(message), c);
  }
  async requestEmail(email: string) {
    await this.relay.email(email);
  }
  async signIn(email: string, code: string) {
    await this.relay.login(this.me, { email, code });
    this.notify();
    await this.resume();
  }
  async devLogin(email: string) {
    await this.relay.login(this.me, { email });
    this.notify();
    await this.resume();
  }
  async desktops() {
    return this.relay.desktops();
  }
  async registerPush(platform: 'apns' | 'fcm', token: string) {
    await this.relay.api('push/register', { platform, token });
  }
  async disablePush() {
    check(this.mobile);
    await this.relay.api('push/register', { disabled: true });
  }
  async wake(
    deviceId: string,
    kind: 'approval' | 'reply' | 'reminder',
    route?: import('./api.ts').AlertRoute
  ) {
    check(!this.mobile && this.peer(deviceId));
    await this.relay.api('push', { deviceId, kind, ...route });
  }
  private async syncRevocations() {
    if (this.mobile || !this.state.credentials || !this.relay.enabled) return;
    for (const id of this.state.pendingRevocations ?? []) {
      uuid(id);
      // A direct-only phone may never have registered with the account.
      const directory = await this.relay.api<{ devices: Peer[] }>('devices');
      if (directory.devices.some((p) => p.deviceId === id))
        await this.relay.api('devices/' + id, undefined, 'DELETE');
      this.state.pendingRevocations = this.state.pendingRevocations?.filter((p) => p !== id);
      await this.save();
    }
  }
  async revoke(deviceId: string, options?: { allowPending?: boolean }) {
    uuid(deviceId);
    check(!this.stopped);
    if (!this.peer(deviceId)) {
      if (this.state.pendingRevocations?.includes(deviceId)) await this.syncRevocations();
      return;
    }
    const link = this.channels.get(deviceId)?.link;
    if (this.state.etsiOfflineKeys) delete this.state.etsiOfflineKeys[deviceId];
    this.discard(deviceId);
    this.forget(deviceId);
    this.state.peers = this.state.peers.filter((p) => p.deviceId !== deviceId);
    if (!this.mobile && this.state.credentials)
      (this.state.pendingRevocations ??= []).push(deviceId);
    if (link?.via === 'direct') this.close(link);
    if (this.mobile && !this.state.peers.length) {
      if (this.online) this.close(this.online);
      this.state = {
        id: crypto.randomUUID(),
        keys: generate(await this.options.generateIdentity?.()),
        peers: [],
        receipts: {}
      };
      this.relay = new Relay(this.options, this.state, this.active, this.save);
    }
    this.notify();
    await this.save();
    // Local trust is durably removed. Reconnect retries pending relay cleanup.
    try {
      await this.syncRevocations();
    } catch (error) {
      if (!options?.allowPending) throw error;
    }
  }
  readonly pairingLimit = 10;
  get pairingFull() {
    return this.state.peers.length >= this.pairingLimit;
  }
  offer() {
    check(
      this.active() &&
        !this.mobile &&
        !this.pairingFull &&
        (this.options.mode === 'direct' ? this.options.direct : this.state.credentials)
    );
    this.reject();
    this.invitation = offer(
      this.me,
      this.options.mode === 'direct' ? undefined : this.state.credentials?.userId
    );
    return this.invitation.qr;
  }
  reject() {
    this.invitation = undefined;
    for (const [id] of this.trials) if (!this.peer(id)) this.discard(id);
    this.notify();
  }
  async pair(qr: string) {
    const invitation = scan(qr, this.state.credentials?.userId);
    await this.begin(invitation.peer, invitation.nonce, true);
  }
  async pairById(deviceId: string) {
    const peer = (await this.desktops()).find((p) => p.deviceId === deviceId);
    check(peer);
    await this.begin(peer, 'directory');
  }
  private async begin(peer: Peer, invite?: string, scanned = false) {
    check(this.mobile && this.active());
    const id = peer.deviceId;
    if (invite) check(!this.peer(id));
    const link = await this.route(peer);
    const attempt = initiate(this.state.keys, this.me, peer, invite, scanned);
    this.discard(id);
    this.offers.set(id, { ...attempt, link });
    const hello = { type: 'hello', signed: attempt.hello };
    await this.write(
      link,
      scanned ? invitationBox(this.state.id, id, invite!, hello) : box(this.state.id, peer, hello)
    );
    this.expire();
  }
  private expire() {
    clearTimeout(this.expiry);
    const all = [...this.offers.values(), ...this.trials.values()];
    if (!all.length) return;
    this.expiry = setTimeout(
      () => {
        for (const item of [...this.offers.values(), ...this.trials.values()]) {
          if (item.expiresAt <= Date.now()) {
            this.discard(item.peer.deviceId);
            if (item.link.via === 'direct') this.close(item.link);
            this.fault = 'The connection timed out.';
            if (this.mobile && this.peer(item.peer.deviceId)) this.schedule();
          }
        }
        this.notify();
        this.expire();
      },
      Math.max(1, Math.min(...all.map((t) => t.expiresAt)) - Date.now())
    );
  }
  private opening(link: Link, f: Frame) {
    const id = f.fromDeviceId;
    const known = this.peer(id);
    let opening: Opening;
    if (!this.mobile && !known) {
      const invitation = this.invitation;
      check(invitation && Date.now() < invitation.expiresAt && !this.pairingFull);
      try {
        opening = openInvitation<Opening>(invitation.nonce, f);
      } catch {
        // Directory enrollment has no optical secret and uses the registered hybrid key.
        check(link.via === 'relay' && invitation.accountId);
        opening = unbox<Opening>(this.state.keys, f);
        check(JSON.parse(opening.signed.payload).invite === 'directory');
      }
      check(opening.type === 'hello');
    } else opening = unbox<Opening>(this.state.keys, f);
    const { type, signed } = opening;
    if (type === 'online' && this.mobile && known && link.via === 'relay') {
      const { to, at } = verify<{ to: string; at: number }>(known, 'online', signed);
      check(
        to === this.state.id && Math.abs(at - Date.now()) < TTL && at > (this.greeted.get(id) ?? 0)
      );
      this.greeted.set(id, at);
      const pending = this.offers.get(id);
      if (pending?.link === link) {
        void this.write(
          link,
          box(this.state.id, known, { type: 'hello', signed: pending.hello })
        ).catch(() => {});
      } else if (!pending && this.channels.get(id)?.link.via !== 'direct')
        void this.begin(known).catch(() => this.schedule());
      return;
    }
    if (type === 'hello' && !this.mobile) {
      check(!this.state.pendingRevocations?.includes(id));
      const existing = this.trials.get(id);
      if (existing && existing.link === link && existing.hello === signed.signature) return;
      if (!known)
        check(
          !this.pairingFull &&
            this.invitation &&
            ![...this.trials.values()].some((t) => !this.peer(t.peer.deviceId))
        );
      const response = answer(this.state.keys, this.me, id, signed, known, this.invitation);
      this.discard(id);
      this.trials.set(id, { ...response, hello: signed.signature, link });
      this.expire();
      void this.write(
        link,
        box(this.state.id, response.peer, { type: 'reply', signed: response.reply })
      ).catch(() => {});
      return;
    }
    const attempt = this.offers.get(id);
    check(this.mobile && type === 'reply' && attempt && link === attempt.link);
    const { channel, peer } = attempt.finish(signed);
    this.offers.delete(id);
    const trial = {
      channel,
      peer,
      link,
      expiresAt: attempt.expiresAt,
      code: known ? undefined : sas(channel.id, attempt.reveal)
    };
    this.trials.set(id, trial);
    void this.transmit(trial, { type: 'proof', reveal: attempt.reveal }).catch(() => {});
    this.notify();
  }
  private receive(link: Link, f: Frame) {
    check(f.toDeviceId === this.state.id);
    if (f.seq === 0) return this.opening(link, f);
    const id = f.fromDeviceId;
    const trial = this.trials.get(id);
    if (trial && f.seq === 1 && trial.link === link) {
      check(trial.expiresAt > Date.now());
      const packet = trial.channel.decrypt<Packet>(f);
      if (this.mobile) {
        check(packet.type === 'ready');
        if (packet.offlineKey !== undefined) {
          bytes(packet.offlineKey, 1216);
          trial.offlineKey = packet.offlineKey;
        }
        if (link.via === 'direct') {
          check(packet.grant);
          bytes(packet.grant, 32);
          trial.grant = packet.grant;
          trial.parts = packet.parts === true;
        }
        void this.establish(trial).catch(() => this.close(link));
      } else {
        check(packet.type === 'proof' && digest(encode(packet.reveal)) === trial.commit);
        if (this.peer(id)) void this.establish(trial).catch(() => this.close(link));
        else {
          trial.code = sas(trial.channel.id, packet.reveal);
          this.notify();
        }
      }
      return;
    }
    const current = this.channels.get(id);
    check(current && current.link === link);
    const message = current.channel.decrypt<Packet>(f);
    this.lastSeen.set(id, Date.now());
    if (!this.mobile && message.type === 'request') {
      const request = verifyRequest(
        message.signed,
        current.peer,
        this.state.id,
        current.channel.id
      );
      this.once(request);
      void this.perform(request, current.peer, current).catch(() => this.close(link));
    } else if (this.mobile && message.type === 'progress')
      this.options.progress?.(message.progress);
    else if (this.mobile && message.type === 'response') {
      const call = this.calls.get(message.nonce);
      if (call && call.channel === current.channel) call.finish(message.result);
    }
  }
  async confirm(deviceId: string) {
    const trial = this.trials.get(deviceId);
    check(
      this.active() &&
        !this.mobile &&
        trial?.code &&
        trial.expiresAt > Date.now() &&
        this.invitation &&
        this.invitation.expiresAt > Date.now()
    );
    this.invitation = undefined;
    await this.establish(trial);
  }
  private async establish(trial: Trial) {
    const peer = trial.peer,
      id = peer.deviceId;
    check(this.active() && !trial.link.closed && trial.expiresAt > Date.now());
    const known = this.peer(id);
    if (
      !known ||
      (this.mobile && this.state.etsiOfflineKeys?.[id] !== trial.offlineKey) ||
      known.direct?.url !== peer.direct?.url ||
      known.direct?.pin !== peer.direct?.pin
    ) {
      check(known || !this.pairingFull);
      const previous = this.state.peers;
      const offline = this.state.etsiOfflineKeys?.[id];
      if (this.mobile) {
        if (trial.offlineKey) (this.state.etsiOfflineKeys ??= {})[id] = trial.offlineKey;
        else if (this.state.etsiOfflineKeys) delete this.state.etsiOfflineKeys[id];
      }
      this.state.peers = this.state.peers.filter((p) => p.deviceId !== id).concat(peer);
      try {
        await this.save();
      } catch (error) {
        // Roll back this trial only. A concurrent unlink must stay unlinked.
        if (this.peer(id) === peer) {
          this.state.peers = this.state.peers.filter((p) => p.deviceId !== id);
          if (known) this.state.peers.splice(previous.indexOf(known), 0, known);
          if (this.mobile && this.state.etsiOfflineKeys) {
            if (offline === undefined) delete this.state.etsiOfflineKeys[id];
            else this.state.etsiOfflineKeys[id] = offline;
          }
        }
        if (this.trials.get(id) === trial) this.discard(id);
        throw error;
      }
    }
    check(this.active() && this.trials.get(id) === trial && this.peer(id));
    const old = this.channels.get(id)?.link;
    this.forget(id);
    this.channels.set(id, trial);
    this.trials.delete(id);
    if (old?.via === 'direct' && old !== trial.link) this.close(old);
    this.lastSeen.set(id, Date.now());
    this.fault = undefined;
    if (!this.mobile) {
      const socket = trial.link.socket;
      if (trial.link.via === 'direct') socket.bindUploads?.(trial.peer);
      await this.transmit(trial, {
        type: 'ready',
        offlineKey:
          this.options.offlineDrops && this.state.etsiOfflineSeed
            ? b64(etsi.getPublicKey(bytes(this.state.etsiOfflineSeed, etsi.seedSize)))
            : undefined,
        grant: socket.blobToken,
        parts: socket.bindUploads ? true : undefined
      });
    }
    this.notify();
  }
  private once(request: Request) {
    for (const [id, until] of this.seen) if (until <= Date.now()) this.seen.delete(id);
    check(this.seen.size < 4096 && !this.seen.has(request.nonce));
    this.seen.set(request.nonce, request.expiresAt);
  }
  private async perform(r: Request, peer: Peer, c?: Channel) {
    const active = () =>
      this.active() && this.peer(peer.deviceId) && (!c || this.channels.get(peer.deviceId) === c);
    const progress = (progress: Progress) => {
      if (c && active()) {
        try {
          void this.transmit(c, { type: 'progress', progress }).catch(() => {});
        } catch {
          /* A later update can be smaller. */
        }
      }
    };
    let result: Result | undefined;
    try {
      const files: Media[] = [];
      for (const m of r.attachments) {
        check(active());
        files.push(
          await this.relay.download(m, c?.link.via === 'direct' ? c.link.socket : undefined, !c)
        );
      }
      check(active() && this.options.action && r.expiresAt > Date.now());
      if (!c) {
        // Keep a durable receipt before starting a chat, including across a crash.
        this.state.receipts[r.nonce] = r.expiresAt;
        try {
          await this.save();
        } catch (error) {
          delete this.state.receipts[r.nonce];
          throw error;
        }
        check(active());
      }
      if (r.action.type === 'revoke_device') {
        check(c);
        await this.transmit(c, { type: 'response', nonce: r.nonce, result: {} });
        await this.revoke(peer.deviceId);
        return;
      }
      result = await this.options.action(r.action, files, progress, peer);
    } catch (error) {
      if (!c) throw error;
    }
    if (c && active()) {
      try {
        await this.transmit(c, { type: 'response', nonce: r.nonce, result });
      } catch {
        await this.transmit(c, { type: 'response', nonce: r.nonce });
      }
    }
  }
  private async request(
    peer: Peer,
    action: Action,
    files: Media[],
    c?: Channel,
    progress?: UploadProgress
  ) {
    check(this.active() && this.mobile && (!files.length || action.type === 'chats.send'));
    const direct = c?.link.via === 'direct' ? peer.direct : undefined;
    if (c?.link.via === 'direct') check(direct);
    const attachments = await this.relay.upload(
      peer,
      files,
      !c,
      direct,
      c?.grant,
      c?.parts,
      progress,
      () => !c || this.channels.get(peer.deviceId) === c
    );
    const issuedAt = Date.now(),
      nonce = crypto.randomUUID();
    const request: Request = {
      channel: c?.channel.id ?? 'offline',
      from: this.state.id,
      to: peer.deviceId,
      nonce,
      issuedAt,
      expiresAt: issuedAt + (c ? TTL : DAY),
      action,
      attachments
    };
    return { nonce, signed: sign(this.state.keys, 'action', request) };
  }
  async send(
    deviceId: string,
    action: Action,
    files: Media[] = [],
    progress?: UploadProgress
  ): Promise<Result> {
    const c = this.channels.get(deviceId);
    if (!c) throw Error('Connect to the desktop first.');
    // A retry is safe only before submitting the signed chat request.
    const { nonce, signed } = await this.request(c.peer, action, files, c, progress).catch(
      (error) => {
        if (files.length) throw new UploadInterrupted();
        throw error;
      }
    );
    if (files.length && this.channels.get(deviceId) !== c) throw new UploadInterrupted();
    check(this.active() && this.channels.get(deviceId) === c && this.calls.size < 64);
    return new Promise<Result>((resolve, reject) => {
      const timer = setTimeout(() => {
        finish();
        this.forget(deviceId);
        this.notify();
        this.schedule();
      }, 30000);
      const finish = (value?: Result) => {
        clearTimeout(timer);
        this.calls.delete(nonce);
        if (value) resolve(value);
        else reject(Error('The desktop could not confirm this request.'));
      };
      this.calls.set(nonce, { channel: c.channel, finish });
      try {
        void this.transmit(c, { type: 'request', signed }).catch(() => finish());
      } catch {
        finish();
      }
    });
  }
  async drop(
    deviceId: string,
    action: Extract<Action, { type: 'chats.send' }>,
    files: Media[] = []
  ): Promise<Result> {
    const peer = this.peer(deviceId);
    check(
      peer && this.relay.enabled && action.type === 'chats.send' && !this.channels.has(deviceId)
    );
    const offlineKey = this.state.etsiOfflineKeys?.[deviceId];
    check(offlineKey);
    const { signed } = await this.request(peer, action, files);
    await this.relay.api('drops', sealDrop(this.state.id, peer.deviceId, offlineKey, signed));
    return { queued: true };
  }
  private async syncDrops(offline?: boolean) {
    const enabled = this.options.offlineDrops === true;
    if (offline !== enabled) await this.relay.api('offline', { enabled });
    if (!enabled) return;
    const { drops } = await this.relay.api<{ drops: { dropId: string; frame: Frame }[] }>('drops');
    for (const drop of drops.slice(0, 10)) {
      try {
        uuid(drop.dropId);
        const f = readFrame(JSON.stringify(drop.frame)),
          peer = this.peer(f.fromDeviceId);
        check(peer && f.toDeviceId === this.state.id);
        check(this.state.etsiOfflineSeed);
        const r = verifyRequest(
          openDrop(this.state.etsiOfflineSeed, f),
          peer,
          this.state.id,
          'offline'
        );
        const receipts = this.state.receipts;
        for (const [id, until] of Object.entries(receipts))
          if (until <= Date.now()) delete receipts[id];
        if (!receipts[r.nonce]) {
          check(Object.keys(receipts).length < 128);
          await this.perform(r, peer);
        }
        for (const attachment of r.attachments)
          await this.relay.api('blobs/' + attachment.blobId, undefined, 'DELETE');
        await this.relay.api('drops/' + drop.dropId, undefined, 'DELETE');
      } catch {
        this.fault = 'An offline message could not be opened.';
        this.notify();
      }
    }
  }
}
