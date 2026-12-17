// Which tools the user's AI app ran on a request, read from the events it printed: by server and
// name with a count, never what a tool was given or gave back. Null means Uuli could not tell.
import type { ToolUse } from '@uuli/contract';

/**
 * The tool Claude answers through when it is given a JSON schema. It is the answer itself, not a
 * tool that ran on the Mac or reached a server, so it is never counted.
 */
const CLAUDE_ANSWER_TOOL = 'StructuredOutput';

/**
 * The tools a Claude call ran, from its `stream-json` output: each `tool_use` block of its
 * `assistant` events, counted once per block id. A name `mcp__<server>__<tool>` is that server's
 * tool; any other is the app's own (`builtin`). A call finished when a `user` event holds a
 * `tool_result` for its id that is not an error. Null when the output holds no `result` event,
 * or a block whose name cannot be read.
 */
export function claudeToolsUsed(stdout: string): ToolUse[] | null {
  const events = jsonEvents(stdout);
  if (!events.some((e) => e.type === 'result')) return null;
  const blocks = (type: string) =>
    events
      .filter((e) => e.type === type)
      .flatMap((e) => {
        const content = asObject(e.message)?.content;
        return Array.isArray(content) ? content.map(asObject) : [];
      });
  const finished = new Set(
    blocks('user')
      .filter((b) => b?.type === 'tool_result' && b.is_error !== true)
      .map((b) => b?.tool_use_id)
  );
  const used = new ToolCount();
  for (const block of blocks('assistant')) {
    if (block?.type !== 'tool_use') continue;
    if (typeof block.name !== 'string') return null;
    if (block.name === CLAUDE_ANSWER_TOOL) continue;
    used.add(
      block.id,
      claudeTool(block.name),
      typeof block.id === 'string' && finished.has(block.id)
    );
  }
  return used.list();
}

/**
 * The tools a Codex call ran, from its `--json` output: each `item.completed` event's item,
 * counted once per item id. An `mcp_tool_call` is its server's tool; a `command_execution` is a
 * command run on this Mac. A call finished when its item's status is `completed`, not `failed`.
 * Null when the output holds no `thread.started` or `turn.completed` event, or an MCP item
 * whose server or tool cannot be read.
 */
export function codexToolsUsed(stdout: string): ToolUse[] | null {
  const events = jsonEvents(stdout);
  if (!events.some((e) => e.type === 'thread.started' || e.type === 'turn.completed')) return null;
  const used = new ToolCount();
  for (const e of events) {
    if (e.type !== 'item.completed') continue;
    const item = asObject(e.item);
    const result = asObject(item?.result);
    const done =
      item?.status === 'completed' &&
      !item.error &&
      result?.isError !== true &&
      result?.is_error !== true;
    if (item?.type === 'command_execution')
      used.add(item.id, { server: 'builtin', tool: 'command_execution' }, done);
    else if (item?.type === 'web_search')
      used.add(item.id, { server: 'builtin', tool: 'web_search' }, done || item.status == null);
    else if (item?.type === 'mcp_tool_call') {
      if (typeof item.server !== 'string' || typeof item.tool !== 'string') return null;
      used.add(item.id, { server: item.server, tool: item.tool }, done);
    }
  }
  return used.list();
}

/** Each line of an app's output that is a JSON object, in order; any other line is skipped. */
export function jsonEvents(stdout: string): Record<string, unknown>[] {
  const events: Record<string, unknown>[] = [];
  for (const line of stdout.split('\n')) {
    const event = parseObject(line);
    if (event) events.push(event);
  }
  return events;
}

/** `text` as a JSON object, or null when it is not one. */
export function parseObject(text: string): Record<string, unknown> | null {
  try {
    return asObject(JSON.parse(text));
  } catch {
    return null;
  }
}

function asObject(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** Claude names an MCP tool `mcp__<server>__<tool>`; the server's name ends at its first `__`. */
function claudeTool(name: string): Pick<ToolUse, 'server' | 'tool'> {
  const rest = name.startsWith('mcp__') ? name.slice('mcp__'.length) : '';
  const cut = rest.indexOf('__');
  return cut > 0
    ? { server: rest.slice(0, cut), tool: rest.slice(cut + 2) }
    : { server: 'builtin', tool: name };
}

/** Counts tools by server and name in the order first seen, each event id once. */
class ToolCount {
  private seen = new Set<string>();
  private counts = new Map<string, ToolUse>();

  /** An event with no id is still counted: it ran, though a repeat of it cannot be told apart. */
  add(id: unknown, tool: Pick<ToolUse, 'server' | 'tool'>, done: boolean): void {
    if (typeof id === 'string') {
      if (this.seen.has(id)) return;
      this.seen.add(id);
    }
    const key = JSON.stringify([tool.server, tool.tool]);
    const known = this.counts.get(key) ?? { ...tool, n: 0, done: 0 };
    known.n++;
    if (done) known.done = (known.done ?? 0) + 1;
    this.counts.set(key, known);
  }

  list(): ToolUse[] {
    return [...this.counts.values()];
  }
}
