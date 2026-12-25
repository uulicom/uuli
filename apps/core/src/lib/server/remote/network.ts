import { createHash, randomBytes, randomUUID, X509Certificate } from 'node:crypto';
import { createServer } from 'node:https';
import { isSandboxed, directInterface } from '@uuli/platform';
import {
  FILE_LIMIT,
  FRAME_LIMIT,
  type Peer,
  type RemoteOptions,
  type Socket,
  type Handlers
} from '@uuli/remote-protocol';
import { WebSocketServer, WebSocket } from 'ws';
import { generate } from 'selfsigned';
import { partOf, uploads } from './uploads.ts';
import { desktopDev } from '../homes.ts';
export { desktopIO } from '../ai/remote-transport.ts';

// An installed copy and Daily Dev can run on the same Mac and tailnet.
export const phonePort = (daily: boolean) => (daily ? 4615 : 4614);

type Options = Pick<RemoteOptions, 'load' | 'save'> & {
  active: () => boolean;
  accept: (socket: Socket) => Handlers;
  allowLan?: boolean;
  record: NonNullable<RemoteOptions['record']>;
};
type Inbox = Map<string, { data: Buffer; expires: number }>;
async function certificate(options: Options) {
  const saved = await options.load();
  if (saved) {
    const tls = JSON.parse(saved) as { key: string; cert: string };
    if (Date.parse(new X509Certificate(tls.cert).validTo) > Date.now()) return tls;
  }
  const { private: key, cert } = await generate([{ name: 'commonName', value: 'Uuli Direct' }], {
    algorithm: 'sha256',
    keyType: 'ec',
    notAfterDate: new Date(Date.now() + 365 * 86400000 * 5)
  });
  await options.save(JSON.stringify({ key, cert }));
  return { key, cert };
}

// Only this listener speaks to the phone. It has no desktop cookie or route forwarding.
export async function listenDirect(options: Options) {
  const target = await directInterface(!!options.allowLan);
  if (!target || !options.active()) throw Error('No direct network available');
  const tls = await certificate(options);
  const pin = createHash('sha256').update(new X509Certificate(tls.cert).raw).digest('base64url');
  const inboxes = new Map<string, Inbox>();
  const partial = uploads();
  const paired = new Map<string, Peer>();
  const server = createServer({
    ...tls,
    minVersion: 'TLSv1.2',
    requestTimeout: 30000,
    headersTimeout: 5000
  });
  const wss = new WebSocketServer({
    noServer: true,
    perMessageDeflate: false,
    maxPayload: FRAME_LIMIT
  });
  let closed = false,
    used = 0;
  const active = () => !closed && options.active();
  function remove(inbox: Inbox, id: string) {
    const item = inbox.get(id);
    if (item) {
      inbox.delete(id);
      used -= item.data.length;
    }
    return item;
  }
  const sweep = setInterval(() => {
    partial.sweep();
    for (const inbox of inboxes.values())
      for (const [id, b] of inbox) if (b.expires <= Date.now()) remove(inbox, id);
  }, 30000).unref();
  server.maxConnections = 24;
  server.on('request', async (request, response) => {
    const token = request.headers.authorization?.match(/^Bearer ([\w-]{43})$/)?.[1];
    const inbox = token && inboxes.get(token);
    const n = Number(request.headers['content-length']);
    const part = request.method === 'PUT' ? partOf(request.headers, n) : undefined;
    const peer = token && paired.get(token);
    if (
      !inbox ||
      !active() ||
      (part ? !peer : request.method !== 'POST') ||
      request.url !== '/api/remote/blobs' ||
      request.headers.origin ||
      request.headers['content-type'] !== 'application/octet-stream' ||
      !Number.isSafeInteger(n) ||
      (!part && n <= 16) ||
      n > FILE_LIMIT + 16 ||
      used + n > 4 * FILE_LIMIT ||
      (!part && inbox.size >= 6)
    ) {
      response.writeHead(403, { connection: 'close' }).end();
      return;
    }
    used += n;
    let stored = false;
    try {
      await options.record('blob', n, 'direct', async () => {
        if (!active()) throw Error();
        const data = Buffer.alloc(n);
        let offset = 0;
        for await (const chunk of request) {
          if (!active() || offset + chunk.length > n) throw Error();
          chunk.copy(data, offset);
          offset += chunk.length;
        }
        if (offset !== n || !active() || inboxes.get(token) !== inbox) throw Error();
        const blobId = part?.id ?? randomUUID();
        let received: number | undefined;
        if (part) {
          if (!peer || paired.get(token) !== peer) throw Error();
          received = partial.put(peer, part, data);
        } else {
          inbox.set(blobId, { data, expires: Date.now() + 900000 });
          stored = true;
        }
        response
          .writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
          .end(JSON.stringify({ blobId, received }));
      });
    } catch {
      response.destroy();
    } finally {
      if (!stored) used -= n;
    }
  });
  server.on('upgrade', (req, socket, head) => {
    if (!active() || req.headers.origin || req.url !== '/v1/socket' || wss.clients.size >= 12) {
      socket.destroy();
      return;
    }
    socket.on('error', () => socket.destroy());
    void options
      .record('session', 0, 'direct', async () => {
        if (!active()) throw Error();
        wss.handleUpgrade(req, socket, head, (ws) => {
          const grant = randomBytes(32).toString('base64url'),
            inbox: Inbox = new Map();
          inboxes.set(grant, inbox);
          let handlers: Handlers | undefined;
          const timer = setTimeout(() => ws.terminate(), 150000).unref();
          ws.on('error', () => ws.terminate());
          ws.on('close', () => {
            clearTimeout(timer);
            paired.delete(grant);
            inboxes.delete(grant);
            for (const id of inbox.keys()) remove(inbox, id);
            handlers?.closed();
          });
          try {
            handlers = options.accept({
              blobToken: grant,
              bindUploads(peer) {
                if (!inboxes.has(grant)) throw Error();
                paired.set(grant, peer);
              },
              takeBlob(id) {
                const peer = paired.get(grant);
                if (!active() || !inboxes.has(grant)) throw Error('File unavailable');
                const complete = peer && partial.take(peer, id);
                if (complete) return complete;
                const blob = remove(inbox, id);
                if (!active() || !blob || blob.expires <= Date.now())
                  throw Error('File unavailable');
                return blob.data;
              },
              send(data) {
                if (
                  !active() ||
                  ws.readyState !== WebSocket.OPEN ||
                  ws.bufferedAmount > FRAME_LIMIT * 8
                )
                  throw Error('Phone disconnected');
                if (JSON.parse(data).seq > 0) clearTimeout(timer);
                ws.send(data);
              },
              close: () => ws.terminate()
            });
          } catch {
            ws.terminate();
            return;
          }
          ws.on('message', (data, binary) => {
            if (binary || !active()) ws.terminate();
            else handlers?.message(data.toString());
          });
        });
      })
      .catch(() => socket.destroy());
  });
  const close = () => {
    closed = true;
    clearInterval(sweep);
    partial.clear();
    paired.clear();
    for (const ws of wss.clients) ws.terminate();
    wss.close();
    server.close();
    server.closeAllConnections();
  };
  try {
    if (!active()) throw Error();
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(isSandboxed() ? 0 : phonePort(desktopDev()), target.ip, resolve);
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string' || !active()) throw Error();
    const forget = (peer: Peer) => {
      for (const [grant, owner] of paired)
        if (owner.deviceId === peer.deviceId) paired.delete(grant);
      partial.forget(peer);
    };
    return { forget, direct: { url: 'https://' + target.ip + ':' + addr.port, pin }, close };
  } catch (error) {
    close();
    throw error;
  }
}
