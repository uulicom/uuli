// Core owns this endpoint, not the AppContainer. Rust authenticates with a
// one-turn nonce after checking the owner PID. The ACP client sees only the
// scratch helper and pipe id. Its MCP requests carry no Core credentials.
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, type Socket } from 'node:net';
import { win32 } from 'node:path';

const MAX = 4 * 1024 * 1024;
type Dict = Record<string, unknown>;
const dict = (value: unknown): value is Dict =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const idOf = (v: unknown) =>
  (typeof v === 'string' && v.length > 0 && v.length <= 128) || Number.isSafeInteger(v);
type Dispatch = (request: Request) => Promise<Response>;
type Live = { url: string; token: string };
export function windowsHelper(helper = process.env.UULI_PROJECT_HELPER) {
  return helper && /^[A-Za-z]:\\[^\0\r\n]*\.exe$/i.test(helper) ? helper : undefined;
}

export function brokerSession(signal: AbortSignal, live?: Live, dispatch?: Dispatch) {
  let ready = false,
    prompting = false,
    calls = 0,
    serial = 0;
  const inFlight = new Set<unknown>();
  return {
    get ready() {
      return ready;
    },
    get pending() {
      return calls > 0;
    },
    prompt(value: boolean) {
      prompting = value;
    },
    async handle(data: unknown, connection: AbortSignal) {
      if (
        signal.aborted ||
        connection.aborted ||
        !dict(data) ||
        data.jsonrpc !== '2.0' ||
        !idOf(data.id)
      )
        return;
      const { id, method } = data;
      const result = (result: unknown) => ({ jsonrpc: '2.0', id, result });
      const deny = () => ({
        jsonrpc: '2.0',
        id,
        error: { code: -32600, message: 'Request unavailable' }
      });
      const params = data.params ?? {};
      if (!dict(params)) return deny();
      if (method === 'initialize') {
        const version = params.protocolVersion;
        return result({
          protocolVersion:
            typeof version === 'string' &&
            ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'].includes(version)
              ? version
              : '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'uuli-local', version: '1' }
        });
      }
      if (method === 'ping') return result({});
      if (method !== 'tools/list' && method !== 'tools/call') return deny();
      const list = method === 'tools/list';

      // During the version probe, even tool discovery returns no user data.
      if (!live || !dispatch) {
        if (list) ready = true;
        return list ? result({ tools: [] }) : deny();
      }
      if (
        !list &&
        (!prompting ||
          typeof params.name !== 'string' ||
          !/^[a-z0-9_]{1,100}$/.test(params.name) ||
          (params.arguments !== undefined && !dict(params.arguments)))
      )
        return deny();
      if (inFlight.size >= 12 || inFlight.has(id)) return deny();
      inFlight.add(id);
      if (!list) calls++;
      const stop = AbortSignal.any([signal, connection]);
      try {
        const localId = ++serial;
        const response = await dispatch(
          new Request(live.url, {
            signal: stop,
            method: 'POST',
            headers: {
              authorization: 'Bearer ' + live.token,
              'content-type': 'application/json',
              accept: 'application/json, text/event-stream',
              'mcp-protocol-version': '2025-06-18'
            },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: localId,
              method,
              params: list ? {} : { name: params.name, arguments: params.arguments ?? {} }
            })
          })
        );
        if (stop.aborted || !response.ok) return deny();
        const body: unknown = await response.json();
        if (!dict(body) || body.id !== localId || !dict(body.result)) return deny();
        if (list) {
          if (!Array.isArray(body.result.tools)) return deny();
          ready = true;
        }
        return result(body.result);
      } catch {
        return deny();
      } finally {
        inFlight.delete(id);
        if (!list) calls--;
      }
    }
  };
}

export async function windowsBridge(
  cwd: string,
  signal: AbortSignal,
  live?: Live,
  dispatch?: Dispatch
) {
  const helper = windowsHelper();
  if (
    process.platform !== 'win32' ||
    !helper ||
    !/^uuli-ai-[a-z0-9]{6}$/i.test(win32.basename(cwd))
  )
    throw Error('ACP isolation unavailable');
  signal.throwIfAborted();
  const id = randomUUID(),
    token = randomBytes(32).toString('hex');
  const lifetime = new AbortController();
  const stop = AbortSignal.any([signal, lifetime.signal]);
  const session = brokerSession(stop, live, dispatch);
  let active: Socket | undefined;
  const clients = new Set<Socket>();
  const server = createServer((socket) => {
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
        const line = pending.slice(0, end);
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
    server.listen({ path: '\\\\.\\pipe\\uuli-acp-host-' + id, exclusive: true }, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const close = () => {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    for (const socket of clients) socket.destroy();
    server.close();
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
    helper,
    session,
    cwd: win32.join(cwd, 'box'),
    close,
    server: {
      name: 'uuli-local',
      command: win32.join(cwd, 'box', 'uuli-acp-tools.exe'),
      args: ['--uuli-acp-tools', id],
      env: []
    }
  };
}
export type WindowsBridge = Awaited<ReturnType<typeof windowsBridge>>;
export function isolatedWindowsProgram(
  bridge: WindowsBridge,
  binary: string,
  args: string[],
  sha: string,
  env: NodeJS.ProcessEnv
) {
  if (
    bridge.helper !== windowsHelper() ||
    !/^[a-f0-9]{64}$/.test(sha) ||
    !/^[a-z]:\\[^\r\n\0]*\.exe$/i.test(binary)
  )
    throw Error('ACP program unavailable');
  Object.assign(env, {
    UULI_ACP_OWNER: String(process.pid),
    UULI_ACP_TOKEN: bridge.token,
    UULI_ACP_SHA256: sha
  });
  return {
    file: bridge.helper,
    prefix: ['--uuli-project-box', '--acp', binary, bridge.id, ...args]
  };
}
