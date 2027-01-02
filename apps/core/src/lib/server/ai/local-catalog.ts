import { toolTokens } from '../tool-tokens.ts';
import { compactSchema } from '../tool-schema.ts';
import { sessionOf } from '../live/session.ts';
import { remoteActions } from '../live/repo-remote.ts';
import type { LiveTurn } from '../live/turn.ts';

type Tool = { name: string; description?: string; inputSchema: Record<string, unknown> };
type Block = { type: string; text?: string; mimeType?: string; data?: string };
export type LocalReply = {
  tools?: Tool[];
  isError?: boolean;
  content?: Block[];
  _meta?: { 'uuli/launchPrecondition'?: true };
};

// The compact view narrows the same authenticated tools and never grants permission.
const handoffTools = new Set([
  'start_chats',
  'spawn_worker',
  'message_worker',
  'check_workers',
  'request_access_review',
  'control_workers'
]);
const workerTools = new Set([
  'handoff_status',
  'read_attachment',
  'report_handoff',
  'report_blocker',
  'escalate_to_user'
]);
const codingActions = ['inspect', 'lookup_cli', 'run_cli'];
const codingDescriptions: Record<string, string> = {
  connection_tools:
    'List tools by account slug. Add keywords to inspect up to 12 matching schemas.',
  connection_call: 'Call one tool on a connected account by slug.',
  pull_request:
    'Read the selected GitHub origin with approval. Resolve a branch or open PR number first. Only fetch on request with the same selector and full expectedSha. Leaves files and refs unchanged.',
  list_folder: 'List a folder.',
  show_image: 'Show a local screenshot or mockup inline in this chat.',
  read_file: 'Read a project file.',
  search_files: 'Find files or search their text.',
  write_file: 'Create a file. Quote exact consent in because or wait for approval.',
  edit_file: 'Replace exact text. Quote exact consent in because or wait for approval.',
  delete_file: 'Remove a file with consent or approval.',
  move_file: 'Move a file with consent or approval.',
  list_checks: 'List available project checks.',
  run_check: 'Run a listed project check.',
  commit: 'Commit approved changes only on explicit request.',
  draft: 'Prepare a draft for review without sending it.',
  inspect_git: 'Inspect checkout status, diff, history or HEAD using work session permissions.',
  run_command:
    'Run a foreground shell command in this checkout. Never push, commit via shell or start a server.',
  dev_server:
    'Check status, lease an available port, start or inspect a loopback preview. Reuse it across edits. Use open without browser for in-chat Preview. External browsers only on explicit request. Use close for a Preview tab and stop for server shutdown.',
  folder_settings: 'Inspect folder scripts or look up and run a connected CLI with literal args.'
};
function codingTool(tool: Tool): Tool[] {
  if (
    tool.name === 'archive_chat' ||
    tool.name === 'delete_chat' ||
    tool.name === 'work_session' ||
    tool.name === 'request_permission' ||
    tool.name === 'ask_question' ||
    workerTools.has(tool.name) ||
    handoffTools.has(tool.name)
  )
    return [tool];
  if (!Object.hasOwn(codingDescriptions, tool.name)) return [];
  const inputSchema = compactSchema(tool.inputSchema) as { properties: Record<string, object> };
  if (tool.name === 'pull_request') {
    const { action, number, branch, expectedSha, page } = inputSchema.properties;
    const offered = (action as { enum?: string[] }).enum;
    if (!remoteActions.every((name) => offered?.includes(name))) return [];
    inputSchema.properties = {
      action: { ...action, enum: remoteActions },
      number,
      branch,
      expectedSha,
      page
    };
  }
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
  async function rpc(method: string, params: object, signal?: AbortSignal): Promise<LocalReply> {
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
  const ready = new Set([
    ...workerTools,
    'archive_chat',
    'delete_chat',
    'work_session',
    'request_permission',
    'ask_question',
    'show_image',
    'search_memory',
    'read_file',
    'write_file'
  ]);
  if (
    turn.write?.session ||
    turn.native?.trusted ||
    (turn.mode === 'plan' && turn.chat && sessionOf(turn.chat))
  )
    for (const name of handoffTools) ready.add(name);
  if (allowed.has('check_workers')) for (const name of handoffTools) ready.add(name);
  if (turn.write?.session?.worktree) {
    ready.add('inspect_git');
    ready.add('pull_request');
  }
  if (turn.agent.cli === 'codex' && turn.native?.reviewMode === 'ask') ready.add('run_command');
  if (turn.workflowPreview) ready.add('dev_server');
  if (turn.projectPreview || turn.write?.session?.worktree) {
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
    async call(tool: string, args: unknown, signal: AbortSignal): Promise<LocalReply> {
      const action = (args as { action?: unknown } | null)?.action;
      const actions: readonly string[] | undefined =
        tool === 'folder_settings'
          ? codingActions
          : tool === 'pull_request'
            ? remoteActions
            : undefined;
      if (
        allowed.has(tool) &&
        (!coding || !actions || (typeof action === 'string' && actions.includes(action))) &&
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

const common = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'please',
  'tool',
  'tools',
  'can',
  'could',
  'you',
  'look'
]);
export function matchingTools<T extends { name: string }>(tools: T[], query: unknown): T[] {
  if (typeof query !== 'string') return [];
  const identifiers = query.match(/[\p{L}\p{N}_-]+/gu) ?? [];
  const explicit = new Set(identifiers.map((word) => toolTokens(word).join('')));
  const candidates = tools.map((tool) => ({ tool, name: toolTokens(tool.name) }));
  const exact = candidates.filter(({ name }) => explicit.has(name.join('')));
  // An unavailable tool name should not load unrelated tools sharing a word.
  if (exact.length || /_|[a-z][A-Z]|\w-\w/.test(query)) return exact.map(({ tool }) => tool);
  const words = [...new Set(toolTokens(query).filter((w) => w.length >= 3 && !common.has(w)))];
  if (!words.length) return [];
  const phrase = candidates.filter(({ name }) => name.join('') === words.join(''));
  if (phrase.length) return phrase.map(({ tool }) => tool);
  return candidates
    .map(({ tool, name }) => {
      const score = words.reduce(
        (sum, w) => sum + (name.includes(w) ? 2 : name.some((n) => n.startsWith(w)) ? 1 : 0),
        0
      );
      return { tool, score };
    })
    .filter((hit) => hit.score)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map((hit) => hit.tool);
}
