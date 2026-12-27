import { signBytes } from './crypto.ts';
import {
  bytes,
  check,
  decode,
  decryptFile,
  encryptFile,
  json,
  uuid,
  validateManifest,
  validatePeer,
  type Keys,
  type Manifest
} from './crypto.ts';
import {
  SignInRequired,
  type Direct,
  type Media,
  type Peer,
  type RemoteOptions,
  type Socket,
  type UploadProgress,
  type Transport
} from './api.ts';

type Credentials = {
  deviceId: string;
  userId: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  kind: string;
};
export type Stored = {
  etsiOfflineSeed?: string;
  etsiOfflineKeys?: Record<string, string>;
  id: string;
  keys: Keys;
  credentials?: Credentials;
  peers: Peer[];
  pendingRevocations?: string[];
  receipts: Record<string, number>;
};
type Event = Parameters<NonNullable<RemoteOptions['record']>>[0];
const isLocal = (url: string) =>
  ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname);
function origin(value: string) {
  const url = new URL(value.replace(/^ws/, 'http'));
  check(url.protocol === 'https:' || (url.protocol === 'http:' && isLocal(value)));
  return url.origin;
}
const partSize = 48 * 1024;
type Pending = ReturnType<typeof encryptFile> & { id: string; owner: string; received: number };
export class Relay {
  private pending = new WeakMap<Uint8Array, Pending>();
  readonly options: RemoteOptions;
  readonly auth: string;
  readonly host: string;
  needsLogin = false;
  private refresh?: Promise<void>;
  private persist: () => Promise<void>;
  private state: Stored;
  private active: () => boolean;

  constructor(
    options: RemoteOptions,
    state: Stored,
    active: () => boolean,
    persist: () => Promise<void>
  ) {
    this.options = options;
    this.state = state;
    this.active = active;
    this.persist = persist;
    this.auth = origin(options.authUrl ?? 'https://auth.uuli.com');
    this.host = origin(options.relayUrl ?? 'https://relay.uuli.com');
  }
  get enabled() {
    return this.options.mode === 'relay' || this.options.mode === 'prefer-direct';
  }
  async transfer<T>(event: Event, count: number, via: Transport, send: () => Promise<T>) {
    const run = async () => {
      check(this.active() && (via === 'direct' || this.enabled));
      return send();
    };
    const result = await (this.options.record
      ? this.options.record(event, count, via, run)
      : run());
    check(this.active());
    return result;
  }
  private async authPost<T>(path: string, value: unknown): Promise<T> {
    const body = json(value);
    const data = await this.transfer('account', body.length, 'relay', () =>
      this.options.io.request(this.auth + '/v1/auth/' + path, { method: 'POST', body })
    );
    return JSON.parse(decode(data));
  }
  async email(email: string) {
    await this.authPost('email', { email });
  }
  async login(me: Peer, details: { email: string; code: string } | { email: string }) {
    if ('code' in details) check(/^[0-9]{6}$/.test(details.code));
    else check(isLocal(this.auth) && isLocal(this.host));
    let proof = {};
    {
      const { challenge } = await this.authPost<{ challenge: string }>('challenge', {
        deviceId: me.deviceId
      });
      bytes(challenge, 32);
      proof = {
        challenge,
        signature: signBytes(
          this.state.keys,
          json([
            'uuli.device.v4',
            me.deviceId,
            this.options.kind,
            me.identityPubKey,
            me.dhPubKey,
            challenge
          ])
        )
      };
    }
    const data = await this.authPost<Credentials>('code' in details ? 'verify' : 'dev', {
      ...details,
      deviceId: me.deviceId,
      kind: this.options.kind,
      label: this.options.kind === 'desktop' ? 'Desktop' : 'Phone',
      identityPubKey: me.identityPubKey,
      dhPubKey: me.dhPubKey,
      ...proof
    });
    await this.store(data);
  }
  private async store(c: Credentials) {
    uuid(c.userId);
    check(
      c.deviceId === this.state.id &&
        c.kind === this.options.kind &&
        c.expiresAt > Date.now() &&
        c.refreshToken &&
        c.accessToken
    );
    if (this.state.credentials) check(c.userId === this.state.credentials.userId);
    this.state.credentials = c;
    this.needsLogin = false;
    await this.persist();
  }
  async token() {
    check(this.active() && this.enabled);
    const auth = this.state.credentials;
    if (!auth) throw new Error('Sign in to connect.');
    if (auth.expiresAt < Date.now() + 30_000) {
      this.refresh ??= this.authPost<Credentials>('refresh', {
        deviceId: auth.deviceId,
        refreshToken: auth.refreshToken
      })
        .then((c) => this.store(c))
        .catch((error) => {
          if (error instanceof SignInRequired) this.needsLogin = true;
          throw error;
        })
        .finally(() => {
          this.refresh = undefined;
        });
      await this.refresh;
    }
    return this.state.credentials!.accessToken;
  }
  private async request(path: string, event: Event, method: string, body?: Uint8Array, size = 0) {
    const token = await this.token(),
      url = new URL(path, this.host);
    check(url.origin === this.host && !url.username && !url.password);
    return this.transfer(event, body?.length ?? size, 'relay', () =>
      this.options.io.request(url.href, { method, token, body })
    );
  }
  async api<T = unknown>(
    path: string,
    value?: unknown,
    method = value === undefined ? 'GET' : 'POST'
  ): Promise<T> {
    const data = await this.request(
      '/v1/' + path,
      path.startsWith('push')
        ? 'push'
        : path.startsWith('blobs')
          ? 'blob'
          : path.startsWith('drops')
            ? 'frame'
            : 'session',
      method,
      value === undefined ? undefined : json(value)
    );
    return JSON.parse(decode(data));
  }
  async desktops() {
    const data = await this.api<{ devices: (Peer & { kind: string })[] }>('devices');
    return data.devices
      .filter((p) => p.kind === 'desktop')
      .map(({ deviceId, label, identityPubKey, dhPubKey }) => {
        const peer = { deviceId, label, identityPubKey, dhPubKey };
        validatePeer(peer);
        return peer;
      });
  }
  // Only ciphertext survives a disconnect. A new session has to supply its own grant.
  private async uploadParts(
    file: Media,
    peer: Peer,
    direct: Direct,
    grant: string,
    current: () => boolean,
    report: (received: number) => void
  ): Promise<Manifest> {
    const owner = peer.deviceId + ':' + peer.identityPubKey;
    let pending = this.pending.get(file.bytes);
    if (!pending || pending.owner !== owner) {
      pending = { ...encryptFile(file), owner, id: crypto.randomUUID(), received: 0 };
      this.pending.set(file.bytes, pending);
    }
    const { id, data, manifest } = pending;
    const total = data.length;
    // Reconfirm a previous file's last part in case the desktop restarted or expired it.
    let offset = Math.min(pending.received, Math.floor((total - 1) / partSize) * partSize);
    let restarted = false;
    report(offset);
    while (offset < total) {
      const body = data.subarray(offset, offset + partSize);
      let receipt: Uint8Array | undefined;
      for (const delay of [0, 400, 1200]) {
        if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
        check(current());
        try {
          receipt = await this.transfer('blob', body.length, 'direct', () =>
            this.options.io.request(direct.url + '/api/remote/blobs', {
              method: 'PUT',
              pin: direct.pin,
              token: grant,
              part: { id, offset, total },
              body
            })
          );
          break;
        } catch {
          check(current());
        }
      }
      check(receipt && current());
      const { blobId, received } = JSON.parse(decode(receipt));
      check(blobId === id);
      if (received === 0 && offset > 0 && !restarted) {
        restarted = true;
      } else {
        check(received === offset + body.length);
      }
      offset = pending.received = received;
      report(received);
    }
    const result = { ...manifest, blobId: id };
    validateManifest(result);
    return result;
  }

  async upload(
    peer: Peer,
    files: Media[],
    offline: boolean,
    direct?: Direct,
    grant?: string,
    parts = false,
    progress?: UploadProgress,
    current = () => true
  ) {
    check(files.length <= 6);
    const attachments: Manifest[] = [];
    const total = files.reduce((sum, file) => sum + file.bytes.length + 16, 0);
    let sent = 0;
    if (total) progress?.(0, total);
    for (const file of files) {
      if (direct && parts) {
        check(grant && !offline);
        attachments.push(
          await this.uploadParts(file, peer, direct, grant, current, (n) =>
            progress?.(sent + n, total)
          )
        );
        sent += file.bytes.length + 16;
        continue;
      }
      const { data, manifest } = encryptFile(file);
      let blobId: string;
      if (direct) {
        check(grant && !offline);
        const reply = await this.transfer('blob', data.length, 'direct', () =>
          this.options.io.request(direct.url + '/api/remote/blobs', {
            method: 'POST',
            pin: direct.pin,
            body: data,
            token: grant
          })
        );
        blobId = JSON.parse(decode(reply)).blobId;
      } else {
        const ticket = await this.api<{ uploadUrl: string; blobId: string }>('blobs/init', {
          sizeBytes: data.length,
          toDeviceId: peer.deviceId,
          offline
        });
        blobId = ticket.blobId;
        await this.request(ticket.uploadUrl, 'blob', 'PUT', data);
      }
      const m = { ...manifest, blobId };
      validateManifest(m);
      attachments.push(m);
      sent += data.length;
      progress?.(sent, total);
    }
    for (const file of files) this.pending.delete(file.bytes);
    return attachments;
  }
  async download(m: Manifest, direct?: Socket, deferDelete = false) {
    if (direct) {
      check(direct.takeBlob);
      return decryptFile(m, direct.takeBlob(m.blobId));
    }
    const path = 'blobs/' + m.blobId;
    const data = await this.request('/v1/' + path, 'blob', 'GET', undefined, m.sizeBytes + 16);
    const file = decryptFile(m, data);
    if (!deferDelete) await this.api(path, undefined, 'DELETE');
    return file;
  }
}
