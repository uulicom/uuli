import { sessionOf } from '../live/session.ts';
import type { LiveTurn } from '../live/turn.ts';

type Tool = { name: string; description?: string; inputSchema: Record<string, unknown> };
type Block = { type: string; text?: string; mimeType?: string; data?: string };
type Reply = { tools?: Tool[]; isError?: boolean; content?: Block[] };

// The compact view narrows the same authenticated tools and never grants permission.
const handoffTools = new Set(['handoff_work', 'handoff_status']);
const workerTools = new Set([
  'propose_stage_complete',
  'report_handoff',
  'report_blocker',
  'escalate_to_user'
]);
const codingActions = ['inspect', 'lookup_cli', 'run_cli'];
const codingDescriptions: Record<string, string> = {
  connection_tools:
    'List tools by account slug. Add keywords to inspect up to 12 matching schemas.',
  connection_call: 'Call one tool on a connected account by slug.',
  list_folder: 'List a folder.',
  show_image: 'Show a local screenshot or mockup inline in this chat.',
  read_file: 'Read a project file.',
  search_files: 'Find files or search their text.',
  write_file: 'Create a file.',
  edit_file: 'Replace exact text in a file.',
  run_command: 'Run a foreground shell command in this checkout. Never push or start a server.',
  dev_server:
    'Check status, manage or visually inspect a loopback preview. Only open the browser when asked.',
  folder_settings: 'Inspect folder scripts or look up and run a connected CLI with literal args.'
};
function codingTool(tool: Tool): Tool[] {
  if (workerTools.has(tool.name) || handoffTools.has(tool.name)) return [tool];
  if (!Object.hasOwn(codingDescriptions, tool.name)) return [];
  const inputSchema = JSON.parse(
    JSON.stringify(tool.inputSchema, (key, value) =>
      key === 'description' || key === '$schema' ? undefined : value
    )
  );
  if (tool.name === 'folder_settings') {
    const { action, cli, args, outputPage, changedPaths } = inputSchema.properties;
    inputSchema.properties = {
      action: { ...action, enum: codingActions },
      cli,
      args,
      outputPage,
      changedPaths
    };
  }
  return [{ name: tool.name, description: codingDescriptions[tool.name], inputSchema }];
}

// Describe only the current turn's tools. Dispatch through the same authenticated MCP endpoint
// so loading a schema never grants access or bypasses validation, review, or the activity log.
export async function localCatalog(turn: LiveTurn, coding = false) {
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
  const listed = await rpc('tools/list', {});
  const tools = coding ? listed.tools?.flatMap(codingTool) : listed.tools;
  if (!tools?.length) return;
  const allowed = new Set(tools.map((t) => t.name));
  const ready = new Set([...workerTools, 'show_image', 'search_memory', 'read_file', 'write_file']);
  if (
    turn.write?.session ||
    turn.native?.trusted ||
    (turn.mode === 'plan' && turn.chat && sessionOf(turn.chat))
  )
    for (const name of handoffTools) ready.add(name);
  if (turn.write?.session?.worktree) {
    ready.add('folder_settings');
    ready.add('dev_server');
  }
  if (turn.connections?.length) {
    ready.add('connection_tools');
    ready.add('connection_call');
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
      const action =
        tool === 'folder_settings' && coding ? (args as { action?: unknown })?.action : 'inspect';
      if (
        allowed.has(tool) &&
        typeof action === 'string' &&
        codingActions.includes(action) &&
        !signal.aborted
      ) {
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
