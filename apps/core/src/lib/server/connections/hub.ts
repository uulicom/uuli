import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { memory } from '@uuli/memory';
import { recorded } from '../ai/ledger.ts';
import { openGate } from '../gate/index.ts';
import { record } from '../diagnostics.ts';
import { classify, supportedConfig } from './catalog.ts';
import {
  vault,
  environment,
  accounts,
  CredentialTooLarge,
  CredentialStoreUnavailable,
  type StoredAccount,
  type Vault
} from './store.ts';
import { checkedFetch } from '../ai/connection-request.ts';
import { oauth, SignIn, cancelAuth, pendingLink } from './oauth.ts';
import { credentialStoreError, sensitiveEnv, type Account } from '../../connections.ts';
import {
  googleCall,
  googleMeta,
  googleVersion,
  googleWorkspace,
  type GoogleAnswer
} from './google-workspace.ts';
import { connectionLifetime } from './lifetime.ts';

const clients = new Map<string, { client: Client; timer?: NodeJS.Timeout }>();
const queues = new Map<string, Promise<void>>();
export async function serial<T>(id: string, work: () => Promise<T>) {
  const result = (queues.get(id) ?? Promise.resolve()).then(work);
  const done = result.then(
    () => {},
    () => {}
  );
  queues.set(id, done);
  try {
    return await result;
  } finally {
    if (queues.get(id) === done) queues.delete(id);
  }
}
export async function stop(id: string) {
  cancelAuth(id);
  await closeClient(id);
}
async function closeClient(id: string) {
  const live = clients.get(id);
  clients.delete(id);
  clearTimeout(live?.timer);
  await live?.client.close().catch(() => {});
}
export async function shutdown() {
  await Promise.all([...clients.keys()].map(stop));
}
connectionLifetime.shutdown = shutdown;
process.once('beforeExit', () => void shutdown());

async function connect(
  a: StoredAccount,
  data: Vault,
  sync: boolean,
  callback?: { code: string; verifier: string }
) {
  const c = a.config;
  const start = async (
    transport: StdioClientTransport | StreamableHTTPClientTransport | SSEClientTransport
  ) => {
    const client = new Client({ name: 'Uuli', version: '1' });
    clients.set(a.id, { client });
    try {
      const firstInstall = 'command' in c && sync && !a.last_synced_at;
      await client.connect(transport, { timeout: firstInstall ? 300000 : 20000 });
      return client;
    } catch (e) {
      await transport.close().catch(() => {});
      await closeClient(a.id);
      throw e;
    }
  };
  if ('command' in c) {
    const env = await environment(a.id, data.values);
    const transport = new StdioClientTransport({
      command: c.command,
      args: c.args,
      env,
      cwd: env.HOME,
      stderr: 'pipe'
    });
    transport.stderr?.on('data', () => {});
    return start(transport);
  }
  const url = new URL(c.url);
  // The outer row covers the MCP host. SDK discovery and token requests can go elsewhere.
  const serviceFetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const host = new URL(request.url).hostname;
    if (host === url.hostname) return checkedFetch(request);
    const gate = await openGate('service-request');
    const result = await recorded(
      {
        gate,
        to: 'web:' + host,
        bytes: request.body ? (await request.clone().arrayBuffer()).byteLength : 0,
        pieces: 1,
        tools: false,
        model: null,
        profile: null
      },
      async () => {
        const response = await checkedFetch(request);
        return { ok: response.ok, tokens: null, response };
      }
    );
    if (!result.ledgerId) throw Error();
    return result.out.response;
  };
  const headers =
    c.auth === 'bearer'
      ? { Authorization: 'Bearer ' + data.values.token }
      : c.auth === 'headers'
        ? data.values
        : {};
  const authProvider =
    c.auth === 'oauth' ? await oauth(a.id, c.url, data, sync, callback, serviceFetch) : undefined;
  const opts = { requestInit: { headers }, authProvider, fetch: serviceFetch };
  if (googleWorkspace(url)) {
    // An empty session skips the SDK's stateful initialize without sending a session header.
    const transport = new StreamableHTTPClientTransport(url, { ...opts, sessionId: '' });
    transport.setProtocolVersion(googleVersion);
    return start(transport);
  }
  try {
    return await start(new StreamableHTTPClientTransport(url, opts));
  } catch (error) {
    if (![404, 405, 406, 415].includes(Number((error as { code?: number }).code))) throw error;
    return start(
      new SSEClientTransport(url, {
        ...opts,
        eventSourceInit: {
          fetch: (input, init) =>
            serviceFetch(input, {
              ...init,
              headers: { ...Object.fromEntries(new Headers(init?.headers)), ...headers }
            })
        }
      })
    );
  }
}
function scrub<T>(value: T, data: Vault, config: Account['config']): T {
  const secrets = [
    ...Object.entries(data.values)
      .filter(
        ([k, v]) => 'url' in config || config.secretEnvKeys?.includes(k) || sensitiveEnv(k, v)
      )
      .flatMap(([, v]) => {
        const credential =
          'auth' in config && config.auth === 'headers'
            ? /^\s*(?:Bearer|Basic|Token)\s+(\S+)\s*$/i.exec(v)?.[1]
            : undefined;
        return credential ? [v, credential] : [v];
      }),
    data.tokens?.access_token,
    data.tokens?.refresh_token,
    data.client?.client_id,
    data.client?.client_secret
  ]
    .filter((s): s is string => !!s && s.length >= 6)
    .sort((a, b) => b.length - a.length);
  return JSON.parse(
    JSON.stringify(value, (_, v) =>
      typeof v === 'string' ? secrets.reduce((s, k) => s.replaceAll(k, '[hidden]'), v) : v
    )
  );
}
class Denied extends Error {}
type Call = {
  name: string;
  arguments: Record<string, unknown>;
  signal: AbortSignal;
  version: string;
  allowed: () => Promise<boolean>;
  answer?: GoogleAnswer;
};
export class ToolFailure extends Error {}
export async function run(id: string, call?: Call, callback?: { code: string; verifier: string }) {
  return serial(id, async () => {
    const [a] = await accounts(id);
    if (
      !a ||
      !supportedConfig(a.config) ||
      a.status === 'disabled' ||
      (call && (a.status !== 'connected' || JSON.stringify(a.updated_at) !== call.version))
    )
      throw Error();
    const google = 'url' in a.config && googleWorkspace(new URL(a.config.url));
    if (call?.answer && !google) throw new Denied();
    const db = (await memory()).db;
    const start = Date.now();
    let ok = false;
    let connected = false;
    try {
      if (!call) await stop(id);
      clearTimeout(clients.get(id)?.timer);
      const gate = await openGate('service-request');
      const result = await recorded(
        {
          gate,
          to: 'web:' + ('url' in a.config ? new URL(a.config.url).hostname : 'local-mcp'),
          bytes:
            Buffer.byteLength(JSON.stringify(call?.arguments ?? {})) +
            (call?.answer ? Buffer.byteLength(JSON.stringify(call.answer)) : 0),
          pieces: 1,
          tools: false,
          model: null,
          profile: null
        },
        async () => {
          const data = await vault(id);
          call?.signal.throwIfAborted();
          if (data.expires && data.expires < Date.now() + 60000) await stop(id);
          const client = clients.get(id)?.client ?? (await connect(a, data, !call, callback));
          connected = true;
          if (call) {
            call.signal.throwIfAborted();
            if (!(await call.allowed())) throw new Denied();
            call.signal.throwIfAborted();
            const workspace = google ? await googleCall(client, call) : undefined;
            if (workspace?.confirmation)
              return {
                ok: true,
                tokens: null,
                value: null,
                confirmation: scrub(workspace.confirmation, data, a.config),
                requestState: workspace.requestState
              };
            const result = workspace
              ? workspace.result
              : await client.callTool({ name: call.name, arguments: call.arguments }, undefined, {
                  signal: call.signal,
                  timeout: 45000
                });
            return {
              ok: !result.isError,
              tokens: null,
              value: scrub(
                Array.isArray(result.content) && result.content.length
                  ? result.content
                  : (result.structuredContent ?? []),
                data,
                a.config
              )
            };
          }
          const tools = [];
          let cursor: string | undefined;
          do {
            const page = await client.listTools({ cursor, ...(google && { _meta: googleMeta }) });
            tools.push(...page.tools);
            cursor = page.nextCursor;
            if (tools.length > 1000 || (cursor && !page.tools.length)) throw Error();
          } while (cursor);
          if (
            tools.some(
              (t) => !t.name.trim() || t.name.length > 256 || /[\u0000-\u001f\u007f]/.test(t.name)
            )
          )
            throw Error();
          if (new Set(tools.map((t) => t.name)).size !== tools.length) throw Error();
          const cache = classify(tools, a.tools).map(
            ({ name, access, accessOverride, description, inputSchema }) => ({
              name,
              access,
              accessOverride,
              ...scrub({ description, inputSchema }, data, a.config)
            })
          );
          await db.query(
            "update mcp_connections set tools=$2,status='connected',last_error=null,last_synced_at=now(),updated_at=now() where id=$1",
            [id, JSON.stringify(cache)]
          );
          return { ok: true, tokens: null, value: cache.length };
        }
      );
      if (!result.ledgerId) throw Error();
      ok = result.out.ok;
      const live = clients.get(id);
      if (live) live.timer = setTimeout(() => void serial(id, () => stop(id)), 600000).unref();
      return result.out;
    } catch (e) {
      if (e instanceof Denied) {
        await stop(id);
        throw e;
      }
      if (e instanceof UnauthorizedError) e = new SignIn(pendingLink(id));
      if (e instanceof SignIn && e.link && !call && !callback) await closeClient(id);
      else await stop(id);
      const auth =
        e instanceof SignIn || [401, 403].includes(Number((e as { code?: number })?.code));
      if (call && connected && !auth) throw new ToolFailure();
      const storage = e instanceof CredentialStoreUnavailable;
      // A transient connection failure during a call can be retried with the cached catalog.
      if ((!call || auth) && !call?.signal.aborted)
        await db.query(
          'update mcp_connections set status=$2,last_error=$3,updated_at=now() where id=$1',
          [
            id,
            auth ? 'needs_auth' : 'error',
            storage ? credentialStoreError : 'Reconnect in Agents > Connections'
          ]
        );
      if (e instanceof SignIn || e instanceof CredentialTooLarge || (storage && !call && !callback))
        throw e;
      throw Error('Reconnect in Agents > Connections');
    } finally {
      // The account route records its own create, sync or sign-in request.
      if (call || callback)
        record('connection.action', {
          operation: call ? 'call' : 'auth',
          ok,
          ms: Date.now() - start
        });
    }
  });
}
