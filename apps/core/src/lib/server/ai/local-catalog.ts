import type { LiveTurn } from '../live/turn.ts';

type Tool = { name: string; description?: string; inputSchema: Record<string, unknown> };
type Block = { type: string; text?: string; mimeType?: string; data?: string };
type Reply = { tools?: Tool[]; isError?: boolean; content?: Block[] };

// Describe only the current turn's tools. Dispatch through the same authenticated MCP endpoint
// so loading a schema never grants access or bypasses validation, review, or the activity log.
export async function localCatalog(turn: LiveTurn) {
  const { handleLocalMcp } = await import('../live/server.ts');
  let id = 0;
  async function rpc(method: string, params: object, signal?: AbortSignal): Promise<Reply> {
    if (turn.closed || turn.signal?.aborted) throw Error('Turn ended');
    const response = await handleLocalMcp(
      new Request('http://127.0.0.1/mcp/local', {
        method: 'POST',
        signal,
        headers: {
          authorization: 'Bearer ' + turn.token,
          'content-type': 'application/json',
          'mcp-protocol-version': '2025-06-18',
          accept: 'application/json, text/event-stream'
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params })
      })
    );
    if (!response.ok) throw Error('Local tool unavailable');
    const body = await response.json();
    if (!body.result) throw Error('Local tool unavailable');
    return body.result;
  }
  const { tools } = await rpc('tools/list', {});
  if (!tools?.length) return;
  const allowed = new Set(tools.map((t) => t.name));
  const ready = new Set(['search_memory', 'read_file', 'write_file']);
  if (turn.write?.session?.worktree) {
    ready.add('folder_settings');
    ready.add('dev_server');
  }
  if (turn.snapshots?.length) ready.add('read_attachment');
  return {
    spec: {
      type: 'namespace',
      name: 'uuli_local',
      description: 'Uuli tools for this chat. Search for more tools when needed.',
      tools: tools.map(({ name, description, inputSchema }) => ({
        type: 'function',
        name,
        description: description ?? name,
        inputSchema,
        deferLoading: !ready.has(name)
      }))
    },
    async call(tool: string, args: unknown, signal: AbortSignal): Promise<Reply> {
      if (allowed.has(tool) && !signal.aborted) {
        const result = await rpc('tools/call', { name: tool, arguments: args }, signal).catch(
          () => null
        );
        if (result?.content?.length && !signal.aborted) return result;
      }
      return {
        isError: true,
        content: [
          { type: 'text', text: 'Tool unavailable or outcome unknown. Check before retrying.' }
        ]
      };
    }
  };
}

export type LocalCatalog = NonNullable<Awaited<ReturnType<typeof localCatalog>>>;
