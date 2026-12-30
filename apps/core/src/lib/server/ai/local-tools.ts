import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { sensitiveEnv } from '../../connections.ts';
import { openGate } from '../gate/index.ts';
import { openMatcher } from '../gate/match.ts';
import { recorded } from './ledger.ts';
import type { ToolApproval } from './chat-driver.ts';
import type { ConnectorWrites } from './connector-writes.ts';
import type { Program } from './local-programs.ts';

export type LocalTools = {
  names: string[];
  current: (name: string, signal: AbortSignal) => Promise<Program | undefined>;
};
function refused(text: string) {
  return { isError: true, content: [{ type: 'text' as const, text }] };
}

async function service<T>(bytes: number, send: () => Promise<{ value: T; ok: boolean }>) {
  const row = await recorded(
    {
      gate: await openGate('service-request'),
      to: 'web:local-mcp',
      bytes,
      pieces: 1,
      tools: false,
      model: null,
      profile: null
    },
    async () => ({ ...(await send()), tokens: null })
  );
  if (!('out' in row)) throw Error('No service receipt');
  return row.out.value;
}

// Claude gets only an SDK tool proxy. The process, its login, arguments and
// environment stay on this side of the boundary. No resources or client requests.
export function localTools(
  local: LocalTools,
  review: ToolApproval,
  writes: ConnectorWrites,
  stop: AbortSignal
) {
  const clients = new Set<Client>();
  const servers = Object.fromEntries(
    local.names.map((name) => {
      const instance = new McpServer({ name, version: '1' }, { capabilities: { tools: {} } });
      const tools = new Set<string>();
      let opening: Promise<Client> | undefined;
      async function active(signal: AbortSignal) {
        const program = await local.current(name, signal);
        signal.throwIfAborted();
        if (!program) throw Error('Review the local server again.');
        return program.launch;
      }
      async function safeResult(value: unknown, launch: Program['launch']) {
        const text = JSON.stringify(value);
        const hidden = new Set<string>();
        function protect(value: string) {
          if (!value) return;
          hidden.add(value);
          const token = /^\s*(?:Bearer|Basic|Token)\s+(\S+)/i.exec(value)?.[1];
          if (token) hidden.add(token);
          const password = /:\/\/[^/?#\s@]*:([^/?#\s@]+)@/.exec(value)?.[1];
          if (password) hidden.add(password);
        }
        for (const [key, value] of Object.entries(launch.env))
          if (sensitiveEnv(key, value)) protect(value);
        for (const [i, arg] of launch.args.entries()) {
          const flag = /^--?([^=]+)(?:=(.*))?$/.exec(arg);
          if (flag && sensitiveEnv(flag[1], '')) protect(flag[2] ?? launch.args[i + 1] ?? '');
          if (sensitiveEnv('', arg) || /^(?:Bearer|Basic|Token)\s+/i.test(arg)) protect(arg);
        }
        return (
          Buffer.byteLength(text) <= 1_000_000 &&
          ![...hidden].some((v) => text.includes(JSON.stringify(v).slice(1, -1))) &&
          !(await (await openMatcher()).judge([{ text }]))[0]
        );
      }
      async function connect(launch: Program['launch'], signal: AbortSignal) {
        const client = new Client({ name: 'Uuli', version: '1' });
        clients.add(client);
        await client.connect(
          new StdioClientTransport({ ...launch, stderr: 'ignore', maxBufferSize: 4194304 }),
          { signal, timeout: 20000 }
        );
        return client;
      }
      instance.server.setRequestHandler(ListToolsRequestSchema, async (request, extra) => {
        const signal = AbortSignal.any([stop, extra.signal]);
        try {
          return await service(0, async () => {
            const launch = await active(signal);
            const client = await (opening ??= connect(launch, signal));
            const page = await client.listTools(
              { cursor: request.params?.cursor },
              { signal, timeout: 20000 }
            );
            const list = page.tools
              .filter((t) => /^[\w.-]{1,128}$/.test(t.name))
              .map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
            const value = { tools: list, nextCursor: page.nextCursor };
            if (tools.size + list.length > 1000 || !(await safeResult(value, launch)))
              throw Error();
            signal.throwIfAborted();
            for (const tool of list) tools.add(tool.name);
            return { ok: true, value };
          });
        } catch {
          throw Error('Local tools unavailable. Check the server in Settings.');
        }
      });
      instance.server.setRequestHandler(CallToolRequestSchema, async ({ params }, extra) => {
        const signal = AbortSignal.any([stop, extra.signal]);
        const args = params.arguments ?? {};
        const id = randomUUID();
        let message = 'This tool call was not approved.';
        let dispatched = false;
        try {
          if (!tools.has(params.name) || !opening) return refused(message);
          const client = await opening;
          await active(signal);
          if (
            !(await review(
              name,
              params.name,
              args,
              signal,
              undefined,
              id,
              undefined,
              (why) => {
                message = why;
              },
              'profile-program'
            ))
          )
            return refused(message);
          return await service(Buffer.byteLength(JSON.stringify(args)), async () => {
            const launch = await active(signal);
            signal.throwIfAborted();
            dispatched = true;
            const result = await client.callTool(
              { name: params.name, arguments: args },
              undefined,
              { signal, timeout: 45000 }
            );
            const value = {
              content: Array.isArray(result.content) ? result.content : [],
              isError: !!result.isError,
              structuredContent: result.structuredContent
            };
            const safe = await safeResult(value, launch);
            await writes.complete(id, !result.isError, safe ? result : undefined);
            return {
              ok: safe && !result.isError,
              value: safe
                ? value
                : refused('Result withheld for privacy. Do not repeat the operation.')
            };
          });
        } catch {
          if (!dispatched) await writes.cancel(id);
          return refused(
            dispatched
              ? 'Outcome unknown. Verify before trying again.'
              : 'Local tool unavailable. Check the server in Settings.'
          );
        }
      });
      return [name, { name, type: 'sdk' as const, instance }];
    })
  );
  return { servers, close: () => Promise.allSettled([...clients].map((client) => client.close())) };
}
