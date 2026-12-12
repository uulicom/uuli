// Uuli's asking server for Claude Code's `--permission-prompt-tool`: one MCP tool, `permit`, on the
// app's port (`/mcp/ask`), that answers only to the token of a call still running. Claude sends
// `{ tool_name, input, tool_use_id }`; the answer is one text block holding
// `{"behavior":"allow","updatedInput":...}` or `{"behavior":"deny","message":...}`. The wait for
// the user streams as server-sent events with a ping every 15 s, so no idle limit ends it early.
// docs/decisions/2026-12-10_your-ais-tools-ask-you-first.md
import { isLocalHost } from '../local-only.ts';
import { decide, permitCallOf, type PermitCall } from './permits.ts';

/** How often the wait says it is still there, below any idle limit on the way. */
export const PING_MS = 15_000;

const PERMIT_INPUT = {
  type: 'object',
  properties: {
    tool_name: { type: 'string', description: 'The tool the AI wants to run.' },
    input: { type: 'object', description: 'What it would send the tool.' },
    tool_use_id: { type: 'string' }
  },
  required: ['tool_name', 'input']
} as const;

interface RpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const reply = (id: RpcMessage['id'], result: unknown) => ({ jsonrpc: '2.0', id, result });
const failure = (id: RpcMessage['id'], code: number, message: string) => ({
  jsonrpc: '2.0',
  id,
  error: { code, message }
});

function localOrigin(origin: string): boolean {
  const url = URL.parse(origin);
  return (
    !!url && (url.protocol === 'http:' || url.protocol === 'https:') && isLocalHost(url.hostname)
  );
}

/** One request to `/mcp/ask`. Stateless: each request is read on its own, for the token's call. */
export async function handlePermitMcp(request: Request): Promise<Response> {
  const origin = request.headers.get('origin');
  if (origin && !localOrigin(origin)) return new Response('forbidden', { status: 403 });
  const token = (request.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  const call = permitCallOf(token);
  if (!call) return new Response('unauthorized', { status: 401 });
  if (request.method !== 'POST')
    return new Response('method not allowed', { status: 405, headers: { allow: 'POST' } });
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json(failure(null, -32700, 'not JSON'), { status: 400 });
  }
  if (Array.isArray(body) || !body || typeof body !== 'object')
    return Response.json(failure(null, -32600, 'one message at a time'), { status: 400 });
  const msg = body as RpcMessage;
  // A notification or a response wants no answer.
  if (msg.id === undefined || msg.id === null || !msg.method)
    return new Response(null, { status: 202 });
  switch (msg.method) {
    case 'initialize':
      return Response.json(
        reply(msg.id, {
          protocolVersion:
            typeof msg.params?.protocolVersion === 'string'
              ? msg.params.protocolVersion
              : '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'uuli-ask', version: '1' }
        })
      );
    case 'ping':
      return Response.json(reply(msg.id, {}));
    case 'tools/list':
      return Response.json(
        reply(msg.id, {
          tools: [
            {
              name: 'permit',
              description:
                "Asks the user before one of their own tools runs. Uuli's, not the AI's.",
              inputSchema: PERMIT_INPUT
            }
          ]
        })
      );
    case 'tools/call':
      return permitCall(call, msg, request.signal);
    default:
      return Response.json(failure(msg.id, -32601, `no method ${msg.method}`));
  }
}

/** The `permit` tool: the user's answer, streamed once it comes, with pings while it waits. */
function permitCall(call: PermitCall, msg: RpcMessage, signal: AbortSignal): Response {
  const params = msg.params ?? {};
  if (params.name !== 'permit') return Response.json(failure(msg.id, -32602, 'no such tool'));
  const args = (params.arguments ?? {}) as Record<string, unknown>;
  const name = typeof args.tool_name === 'string' ? args.tool_name : '';
  const input =
    args.input && typeof args.input === 'object' && !Array.isArray(args.input)
      ? (args.input as Record<string, unknown>)
      : {};
  const progress = (params._meta as { progressToken?: string | number } | undefined)?.progressToken;
  const enc = new TextEncoder();
  const asked = new AbortController();
  signal.addEventListener('abort', () => asked.abort(), { once: true });
  let ping: ReturnType<typeof setInterval> | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (data: unknown) =>
        controller.enqueue(enc.encode(`event: message\ndata: ${JSON.stringify(data)}\n\n`));
      let pings = 0;
      ping = setInterval(() => {
        try {
          controller.enqueue(enc.encode(': waiting for the user\n\n'));
          if (progress !== undefined)
            send({
              jsonrpc: '2.0',
              method: 'notifications/progress',
              params: { progressToken: progress, progress: ++pings }
            });
        } catch {
          // The stream closed: the wait ends with the call.
        }
      }, PING_MS);
      void decide(call, name, input, asked.signal).then((decision) => {
        clearInterval(ping);
        try {
          send(reply(msg.id, { content: [{ type: 'text', text: JSON.stringify(decision) }] }));
          controller.close();
        } catch {
          // Claude stopped listening; nothing more to say.
        }
      });
    },
    cancel() {
      clearInterval(ping);
      asked.abort();
    }
  });
  return new Response(stream, {
    headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }
  });
}
