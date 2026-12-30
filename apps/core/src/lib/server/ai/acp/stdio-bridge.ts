// Per-turn POSIX stdio MCP bridge over a private Unix socket, plus a zero-data
// HTTP probe endpoint used during connection setup. Core credentials never enter the sandbox.
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createNetServer, type Socket } from 'node:net';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LIVE_SERVER } from '../../agent-tools.ts';
import { brokerSession, type WindowsBridge } from './windows.ts';

const MAX = 4 * 1024 * 1024;
type Dispatch = (request: Request) => Promise<Response>;
type Live = { url: string; token: string };

export interface AcpBridge {
  id: string;
  token: string;
  session: ReturnType<typeof brokerSession>;
  cwd?: string;
  helper?: string;
  helperExec?: string;
  helperScript?: string;
  socketDir?: string;
  close: () => void;
  server: {
    name: string;
    command: string;
    args: string[];
    env: { name: string; value: string }[];
  };
}

export type AnyAcpBridge = WindowsBridge | AcpBridge;

export function isWindowsBridge(bridge: AnyAcpBridge | undefined): bridge is WindowsBridge {
  return !!bridge && typeof bridge.helper === 'string' && typeof bridge.cwd === 'string';
}

export async function posixStdioBridge(
  cwd: string,
  signal: AbortSignal,
  live?: Live,
  dispatch?: Dispatch
): Promise<AcpBridge> {
  const folder = realpathSync(cwd);
  const name = basename(folder);
  const owned = 'uuli-ai-v1_' + process.pid + '_';
  if (
    process.platform === 'win32' ||
    (!/^uuli-ai-[a-z0-9]{6}$/i.test(name) &&
      !(name.startsWith(owned) && /^[a-z0-9]{6}$/i.test(name.slice(owned.length))))
  )
    throw Error('ACP stdio bridge unavailable');
  signal.throwIfAborted();
  const helperExec = realpathSync(process.execPath);
  const helperScript = realpathSync(fileURLToPath(new URL('./stdio-helper.mjs', import.meta.url)));
  let socketDir: string | undefined;
  let sockBase = folder;
  if (Buffer.byteLength(join(sockBase, 'm.sock')) >= 100) {
    socketDir = realpathSync(mkdtempSync(join('/tmp', 'uuli-s-')));
    chmodSync(socketDir, 0o700);
    sockBase = socketDir;
  }
  const sockPath = join(sockBase, 'm.sock');
  if (Buffer.byteLength(sockPath) >= 100) {
    if (socketDir) rmSync(socketDir, { recursive: true, force: true });
    throw Error('ACP stdio socket path too long');
  }
  const id = randomUUID();
  const token = randomBytes(32).toString('hex');
  const tokenPath = join(sockBase, 'm.tok');
  writeFileSync(tokenPath, token, { mode: 0o600 });
  const lifetime = new AbortController();
  const stop = AbortSignal.any([signal, lifetime.signal]);
  const session = brokerSession(stop, live, dispatch);
  let active: Socket | undefined;
  const clients = new Set<Socket>();
  const server = createNetServer((socket) => {
    socket.on('error', () => socket.destroy());
    if (stop.aborted) return socket.destroy();
    clients.add(socket);
    const abort = new AbortController();
    let pending = '',
      authenticated = false,
      outstanding = 0;
    const deadline = setTimeout(() => socket.destroy(), 4000);
    deadline.unref();
    socket.once('close', () => {
      clearTimeout(deadline);
      clients.delete(socket);
      if (active === socket) active = undefined;
      abort.abort();
    });
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      pending += chunk;
      let end;
      while ((end = pending.indexOf('\n')) >= 0) {
        if (end > MAX) return socket.destroy();
        const line = pending.slice(0, end).replace(/\r$/, '');
        pending = pending.slice(end + 1);
        if (!authenticated) {
          if (
            active ||
            !/^[a-f0-9]{64}$/.test(line) ||
            !timingSafeEqual(Buffer.from(line), Buffer.from(token))
          )
            return socket.destroy();
          clearTimeout(deadline);
          authenticated = true;
          active = socket;
          continue;
        }
        if (stop.aborted || outstanding >= 16) return socket.destroy();
        let message: unknown;
        try {
          message = JSON.parse(line);
        } catch {
          return socket.destroy();
        }
        outstanding++;
        void session
          .handle(message, abort.signal)
          .then((reply) => {
            if (!reply || socket.destroyed || stop.aborted) return;
            const frame = JSON.stringify(reply) + '\n';
            if (socket.writableLength + Buffer.byteLength(frame) > MAX * 2) return socket.destroy();
            socket.write(frame);
          })
          .catch(() => socket.destroy())
          .finally(() => outstanding--);
      }
      if (pending.length > (authenticated ? MAX : 64)) socket.destroy();
    });
  });
  server.maxConnections = 4;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(sockPath, () => {
      server.off('error', reject);
      try {
        chmodSync(sockPath, 0o600);
      } catch {
        // Best-effort permission tightening inside the 0o700 scratch folder.
      }
      resolve();
    });
  });
  const close = () => {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    for (const socket of clients) socket.destroy();
    server.close();
    rmSync(sockPath, { force: true });
    rmSync(tokenPath, { force: true });
    if (socketDir) rmSync(socketDir, { recursive: true, force: true });
    signal.removeEventListener('abort', close);
  };
  server.on('error', close);
  signal.addEventListener('abort', close, { once: true });
  if (signal.aborted) {
    close();
    signal.throwIfAborted();
  }
  return {
    id,
    token,
    session,
    helperExec,
    helperScript,
    ...(socketDir ? { socketDir } : {}),
    close,
    server: {
      name: LIVE_SERVER,
      command: helperExec,
      args: [helperScript, sockPath],
      env: []
    }
  };
}

export interface HttpProbe {
  readonly ready: boolean;
  server: {
    type: 'http';
    name: string;
    url: string;
    headers: { name: string; value: string }[];
  };
  close: () => void;
}

// Ephemeral loopback MCP server that exposes zero tools and zero user data.
// Confirms whether an HTTP-capable ACP agent completes initialize and tools/list.
export async function httpProbeServer(signal: AbortSignal): Promise<HttpProbe> {
  signal.throwIfAborted();
  const token = randomBytes(24).toString('hex');
  const expected = Buffer.from('Bearer ' + token);
  const lifetime = new AbortController();
  const stop = AbortSignal.any([signal, lifetime.signal]);
  const session = brokerSession(stop);
  const httpServer = createHttpServer((req, res) => {
    if (stop.aborted || req.method !== 'POST' || req.url !== '/mcp/probe') {
      res.writeHead(404).end();
      return;
    }
    const auth = Buffer.from(req.headers.authorization ?? '');
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) {
      res.writeHead(401).end();
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 65_536) {
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      let body: unknown;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        res.writeHead(400).end();
        return;
      }
      void session
        .handle(body, stop)
        .then((reply) => {
          if (res.destroyed) return;
          if (!reply) {
            res.writeHead(202).end();
            return;
          }
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(reply));
        })
        .catch(() => {
          if (!res.destroyed) res.writeHead(500).end();
        });
    });
  });
  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(0, '127.0.0.1', () => {
      httpServer.off('error', reject);
      resolve();
    });
  });
  const address = httpServer.address();
  if (!address || typeof address === 'string') {
    httpServer.close();
    throw Error('ACP HTTP probe unavailable');
  }
  const close = () => {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    httpServer.close();
    signal.removeEventListener('abort', close);
  };
  httpServer.on('error', close);
  signal.addEventListener('abort', close, { once: true });
  return {
    get ready() {
      return session.ready;
    },
    server: {
      type: 'http',
      name: LIVE_SERVER,
      url: `http://127.0.0.1:${address.port}/mcp/probe`,
      headers: [{ name: 'Authorization', value: 'Bearer ' + token }]
    },
    close
  };
}
