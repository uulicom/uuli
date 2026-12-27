// Daily and fresh Dev only. Never keep event bodies, provider ids or arbitrary names.
import { tokenCounts } from './call-log.ts';
import { isLocalStop } from './local-stop.ts';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { Db } from '@uuli/memory';
import { desktopDev } from '../homes.ts';
import { LIVE_TOOLS, MCP_TOOLS } from './purposes.ts';

type Fields = Record<string, unknown>;
type Provider = 'claude' | 'codex' | 'grok' | 'agy' | 'acp' | 'ollama' | 'lmstudio';
const fields = (x: unknown): Fields => (x && typeof x === 'object' ? (x as Fields) : {});
const count = (x: unknown) =>
  typeof x === 'number' && Number.isSafeInteger(x) && x >= 0 && x <= 2147483647 ? x : null;
const since = (start: number) => Math.round(performance.now() - start);

function split(cli: Provider, usage: unknown) {
  const u = fields(usage);
  const input = count(u.input_tokens);
  const read =
    cli === 'agy' || cli === 'acp'
      ? (count(u.cached_input_tokens) ??
        count(u.cache_read_input_tokens) ??
        count(u.cache_read_tokens))
      : count(cli === 'codex' ? u.cached_input_tokens : u.cache_read_input_tokens);
  const written =
    cli === 'codex'
      ? null
      : (count(u.cache_creation_input_tokens) ??
        (cli === 'agy' || cli === 'acp' ? count(u.cache_write_tokens) : null));
  const uncached =
    cli !== 'codex'
      ? input
      : input !== null && read !== null && read <= input
        ? input - read
        : null;
  return { uncached, read, written };
}

const builtins = new Set([
  'Read',
  'Write',
  'Edit',
  'MultiEdit',
  'NotebookEdit',
  'Bash',
  'Grep',
  'Glob',
  'WebSearch',
  'WebFetch',
  'Agent',
  'Task',
  'TodoWrite',
  'AskUserQuestion',
  'ToolSearch',
  'Skill',
  'ExitPlanMode',
  'EnterPlanMode',
  'ListMcpResourcesTool',
  'ReadMcpResourceTool',
  'command_execution',
  'file_change',
  'web_search',
  'collab_tool_call',
  'dynamic_tool_call',
  'request_user_input'
]);
function label(name: unknown, server?: unknown): string {
  if (typeof name !== 'string') return 'unknown';
  if (server === undefined && name.startsWith('mcp__')) {
    const [, host, tool] = name.split('__');
    return label(tool, host);
  }
  if (server === undefined) return builtins.has(name) ? name : 'other';
  if (
    (server === 'uuli-local' || server === 'uuli-lookups' || server === 'uuli') &&
    (Object.hasOwn(LIVE_TOOLS, name) || Object.hasOwn(MCP_TOOLS, name))
  )
    return name;
  return 'external';
}

type Tool = {
  kind: 'tool';
  tool: string;
  at: number | null;
  ms: number | null;
  end: number | null;
  status: 'incomplete' | 'ok' | 'failed' | 'declined' | 'cancelled';
  result_bytes: number | null;
  external_group?: number;
};
type Observation = {
  kind: 'message' | 'cumulative';
  at: number;
  output: number | null;
} & ReturnType<typeof split>;
type Signal =
  | 'stream_start'
  | 'thinking_start'
  | 'thinking_stop'
  | 'structured_start'
  | 'stream_stop'
  | 'retry'
  | 'thread_reused'
  | 'thread_ineligible'
  | 'thread_unmatched'
  | 'thread_cold'
  | 'thread_pending'
  | 'thread_background'
  | 'thread_exchange'
  | 'thread_config'
  | 'thread_closed'
  | 'thread_clock'
  | 'thread_unavailable'
  | 'thread_discarded'
  | 'thread_masked'
  | 'thread_context'
  | 'thread_history'
  | 'thread_scope'
  | 'thread_identity'
  | 'thread_catalog'
  | 'thread_tool'
  | 'thread_request'
  | 'thread_item'
  | 'thread_cancelled'
  | 'thread_cleanup'
  | 'thread_held'
  | 'turn_start'
  | 'reasoning'
  | 'response'
  | 'update';
type Step = Tool | Observation | { kind: Signal; at: number };

// Step usage is evidence about progress only. Bill the call once from the final ledger row.
export class DevCall {
  private readonly cli: Provider;
  private readonly start: number;
  private readonly tools = new Map<string, Tool>();
  private readonly external = new Map<string, number>();
  private thinkingBlock: number | null = null;
  private readonly answers = new Set<string>();
  private readonly messages = new Map<string, Observation>();
  readonly steps: Step[] = [];
  truncated = false;
  constructor(cli: Provider, start: number) {
    this.cli = cli;
    this.start = start;
  }

  observe(usage: unknown, id?: string) {
    if (this.steps.length >= 2048) {
      this.truncated = true;
      return;
    }
    const prior = id ? this.messages.get(id) : undefined;
    const counters = { ...split(this.cli, usage), output: count(fields(usage).output_tokens) };
    if (prior) {
      Object.assign(prior, counters);
      return;
    }
    const step: Observation = {
      kind: id ? 'message' : 'cumulative',
      at: since(this.start),
      ...counters
    };
    if (id) this.messages.set(id, step);
    this.steps.push(step);
  }

  // Number external tools in order of first use within this call. Never compare arguments.
  private externalGroup(name: unknown, server: unknown) {
    if (typeof name !== 'string' || !name || name.length > 512) return;
    if (server !== undefined && (typeof server !== 'string' || !server || server.length > 512))
      return;
    const key = JSON.stringify([server, name]);
    const group = this.external.get(key) ?? this.external.size + 1;
    this.external.set(key, group);
    return group;
  }

  private tool(
    id: unknown,
    name: unknown,
    done: boolean,
    status: Tool['status'],
    content: unknown,
    server?: unknown
  ) {
    if (typeof id !== 'string' || !id || id.length > 512) {
      this.truncated = true;
      return;
    }
    const now = since(this.start);
    let t = this.tools.get(id);
    if (!t) {
      if (this.steps.length >= 2048) {
        this.truncated = true;
        return;
      }
      t = {
        kind: 'tool',
        tool: label(name, server),
        at: done ? null : now,
        ms: null,
        end: null,
        status: 'incomplete',
        result_bytes: null
      };
      if (t.tool === 'external') t.external_group = this.externalGroup(name, server);
      this.tools.set(id, t);
      this.steps.push(t);
    }
    if (!done || t.status !== 'incomplete') return;
    t.end = now;
    t.status = status;
    t.ms = t.at === null ? null : now - t.at;
    if (content != null)
      t.result_bytes = Buffer.byteLength(
        typeof content === 'string' ? content : JSON.stringify(content)
      );
  }

  event(e: Fields) {
    try {
      const signal = (kind: Signal) => {
        if (this.steps.length < 2048) this.steps.push({ kind, at: since(this.start) });
        else this.truncated = true;
      };
      if (
        e.type === 'thread.state' &&
        [
          'reused',
          'ineligible',
          'unmatched',
          'cold',
          'pending',
          'background',
          'exchange',
          'config',
          'closed',
          'clock',
          'unavailable',
          'discarded',
          'masked',
          'context',
          'history',
          'scope',
          'identity',
          'catalog',
          'tool',
          'request',
          'item',
          'cancelled',
          'cleanup',
          'held'
        ].includes(String(e.phase))
      )
        signal(('thread_' + String(e.phase)) as Signal);
      // Time the provider stream independently of rendered text. Never record block
      // bodies, deltas, signatures, arbitrary block names or provider identifiers.
      if (this.cli === 'claude' && e.type === 'stream_event') {
        const event = fields(e.event);
        if (event.type === 'message_start' || event.type === 'message_stop') {
          this.thinkingBlock = null;
          signal(event.type === 'message_start' ? 'stream_start' : 'stream_stop');
        }
        if (event.type === 'content_block_start') {
          const block = fields(event.content_block);
          if (block.type === 'thinking' && count(event.index) !== null) {
            this.thinkingBlock = count(event.index);
            signal('thinking_start');
          }
          if (block.type === 'tool_use' && block.name === 'StructuredOutput')
            signal('structured_start');
        }
        if (
          event.type === 'content_block_stop' &&
          this.thinkingBlock !== null &&
          event.index === this.thinkingBlock
        ) {
          signal('thinking_stop');
          this.thinkingBlock = null;
        }
        return;
      }
      if (e.type === 'system' && e.subtype === 'api_retry') signal('retry');
      if (e.type === 'turn.started') signal('turn_start');
      if (e.type === 'assistant' || e.type === 'user') {
        const m = fields(e.message);
        if (e.type === 'assistant' && typeof m.id === 'string' && m.id.length <= 512 && m.usage)
          this.observe(m.usage, m.id);
        if (!Array.isArray(m.content)) return;
        for (const part of m.content) {
          const b = fields(part);
          if (b.type === 'tool_use' && b.name === 'StructuredOutput') {
            if (typeof b.id === 'string' && b.id.length <= 512 && this.answers.size < 2048)
              this.answers.add(b.id);
            continue;
          }
          if (e.type === 'assistant' && b.type === 'tool_use')
            this.tool(b.id, b.name, false, 'incomplete', null);
          if (
            e.type === 'user' &&
            b.type === 'tool_result' &&
            !(typeof b.tool_use_id === 'string' && this.answers.has(b.tool_use_id))
          )
            this.tool(b.tool_use_id, 'unknown', true, b.is_error ? 'failed' : 'ok', b.content);
        }
      }
      if (e.type !== 'item.started' && e.type !== 'item.completed') return;
      const item = fields(e.item);
      if (e.type === 'item.completed' && item.type === 'reasoning') signal('reasoning');
      if (e.type === 'item.completed' && item.type === 'agent_message')
        signal(item.phase === 'commentary' ? 'update' : 'response');
      if (
        item.type !== 'mcp_tool_call' &&
        (typeof item.type !== 'string' || !builtins.has(item.type))
      )
        return;
      const result = fields(item.result);
      const failed =
        item.error ||
        result.is_error ||
        result.isError ||
        (typeof item.exit_code === 'number' && item.exit_code !== 0) ||
        (item.status && item.status !== 'completed');
      this.tool(
        item.id,
        item.type === 'mcp_tool_call' ? item.tool : item.type,
        e.type === 'item.completed',
        item.status === 'declined'
          ? 'declined'
          : item.status === 'cancelled'
            ? 'cancelled'
            : failed
              ? 'failed'
              : 'ok',
        result.content ?? result.structured_content ?? item.aggregated_output,
        item.type === 'mcp_tool_call' ? item.server : undefined
      );
    } catch {
      this.truncated = true;
    }
  }

  finish(
    id: string | null,
    usage: unknown,
    firstLine: number | null,
    firstText: number | null,
    api: unknown,
    failure: string | null = null
  ) {
    return {
      egress_id: id,
      failure:
        failure === null
          ? null
          : isLocalStop(failure) ||
              ['no-ledger', 'timeout', 'sign-in', 'unreadable', 'limit', 'cancelled'].includes(
                failure
              )
            ? failure
            : 'failed',
      ms: since(this.start),
      first_line_ms: firstLine,
      first_text_ms: firstText,
      api_ms: count(api),
      ...(this.cli === 'acp' ? { cost_usd: tokenCounts(usage, 'acp').costUsd } : {}),
      ...split(this.cli, usage),
      steps: this.steps,
      truncated: this.truncated
    };
  }
}

type Entry = {
  offset_ms: number;
  result: Pick<ReturnType<DevCall['finish']>, 'steps' | 'truncated' | 'failure'>;
};
type Turn = { start: number; calls: Entry[]; recall_ms: number; closed: boolean };
const active = new AsyncLocalStorage<Turn>();
const liveTurns = new WeakMap<object, Turn>();
export const outsideMetrics = <T>(fn: () => T) => active.exit(fn);
export function withLiveMetrics<T>(live: object, fn: () => T) {
  const turn = liveTurns.get(live);
  return turn && !turn.closed ? active.run(turn, fn) : fn();
}
export function recallTime(ms: number) {
  const turn = active.getStore();
  if (turn && !turn.closed) turn.recall_ms += Math.round(ms);
}

export function beginDevCall(cli: Provider, start: number, live?: object | null) {
  const turn = active.getStore();
  if (!turn || turn.closed) return;
  if (live) liveTurns.set(live, turn);
  const call = new DevCall(cli, start);
  // A thrown call may never reach finish. Its observed steps still belong to this attempt.
  const entry: Entry = {
    offset_ms: Math.round(start - turn.start),
    result: { steps: call.steps, failure: 'failed', truncated: true }
  };
  turn.calls.push(entry);
  return {
    event: (e: Fields) => call.event(e),
    observe: (usage: unknown) => call.observe(usage),
    finish: (...args: Parameters<DevCall['finish']>) => {
      entry.result = call.finish(...args);
    }
  };
}

const ready = new WeakMap<Db, Promise<unknown>>();
function prepare(db: Db) {
  let created = ready.get(db);
  if (!created) {
    created = db
      .exec(
        `
      create table if not exists dev_chat_turns (
        id text primary key, line_id text not null references chat_messages(id) on delete cascade,
        chat_id text not null references chats(id) on delete cascade,
        started_at timestamptz not null, ms integer not null, recall_ms integer not null,
        status text not null, calls integer not null
      );
      create index if not exists dev_chat_turn_time on dev_chat_turns(started_at);
      create table if not exists dev_chat_calls (
        turn_id text not null references dev_chat_turns(id) on delete cascade,
        ordinal integer not null, egress_id text references egress(id) on delete cascade,
        offset_ms integer not null, ms integer, first_line_ms integer, first_text_ms integer,
        api_ms integer, uncached integer, read integer, written integer,
        steps jsonb, truncated boolean, failure text, primary key(turn_id, ordinal)
      );
      create index if not exists dev_chat_call_ledger on dev_chat_calls(egress_id);
    `
      )
      .catch((e: unknown) => {
        ready.delete(db);
        throw e;
      });
    ready.set(db, created);
  }
  return created;
}

export async function measureTurn<T extends { failed?: boolean }>(
  input: { chat?: string; line?: string; signal?: AbortSignal },
  run: () => Promise<T>
): Promise<T> {
  if (!desktopDev() || !input.chat || !input.line) return run();
  const started = new Date().toISOString();
  const turn: Turn = { start: performance.now(), calls: [], recall_ms: 0, closed: false };
  let status = 'failed';
  try {
    const answer = await active.run(turn, run);
    if (!answer.failed) status = 'ok';
    return answer;
  } finally {
    turn.closed = true;
    const ms = since(turn.start);
    try {
      const { memory, EGRESS_KEEP_DAYS } = await import('@uuli/memory');
      const { db } = await memory();
      await prepare(db);
      const id = randomUUID();
      await db.transaction(async (tx) => {
        await tx.query(
          "delete from dev_chat_turns where started_at < now() - $1 * interval '1 day'",
          [EGRESS_KEEP_DAYS]
        );
        await tx.query(
          `insert into dev_chat_turns (id,line_id,chat_id,started_at,ms,recall_ms,status,calls)
          select $1,id,chat_id,$4,$5,$6,$7,$8 from chat_messages where id=$2 and chat_id=$3 and role='you'`,
          [
            id,
            input.line,
            input.chat,
            started,
            ms,
            turn.recall_ms,
            input.signal?.aborted ? 'cancelled' : status,
            turn.calls.length
          ]
        );
        if (turn.calls.length)
          await tx.query(
            `insert into dev_chat_calls (turn_id,ordinal,egress_id,offset_ms,ms,first_line_ms,first_text_ms,api_ms,uncached,read,written,steps,truncated,failure)
          select $1, c.* from jsonb_to_recordset($2::jsonb) as c(ordinal int,egress_id text,offset_ms int,ms int,
            first_line_ms int,first_text_ms int,api_ms int,uncached int,read int,written int,steps jsonb,truncated boolean,failure text)
          where exists(select 1 from dev_chat_turns where id=$1)`,
            [
              id,
              JSON.stringify(
                turn.calls.map(({ offset_ms, result }, i) => ({
                  ordinal: i + 1,
                  offset_ms,
                  ...result
                }))
              )
            ]
          );
      });
    } catch {
      console.warn('uuli: Dev turn measurements unavailable');
    }
  }
}
