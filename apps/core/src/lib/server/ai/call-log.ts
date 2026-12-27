// The calls one chat turn makes, heard at the one exit (`callAi`) while the chat's debug switch is
// on: each call's words as they went and came back, and the model requests and tool calls inside
// it. With no log open nothing is heard and nothing changes.
// docs/decisions/2026-12-09_a-chat-turn-shows-what-it-saw.md
import type { TokenCounts } from '@uuli/contract';
import { outsideMetrics } from './turn-metrics.ts';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { CallPart, TracedCall } from '#lib/chats/turn-trace.ts';

/** One turn's steps, in the order they started, and which part of the turn is running. */
export class CallLog {
  readonly calls: TracedCall[] = [];
  /** The part a call starting now belongs to: the turn moves it on. */
  part: CallPart = 'before';
  private readonly start = performance.now();

  /** Milliseconds from the turn's start to `t`, a `performance.now()` time. */
  since(t: number): number {
    return Math.round(t - this.start);
  }

  /** A finished AI call, placed by when it started: calls are heard only as they finish. */
  add(call: TracedCall): void {
    const after = this.calls.findIndex((c) => c.at > call.at);
    this.calls.splice(after < 0 ? this.calls.length : after, 0, call);
  }

  /** A step on this Mac with no AI: its name and how long it took. */
  async local<T>(
    { purpose, label }: { purpose: string; label: string },
    run: () => Promise<T>
  ): Promise<T> {
    const t = performance.now();
    const step: TracedCall = {
      kind: 'local',
      part: this.part,
      purpose,
      label,
      model: null,
      effort: null,
      at: this.since(t),
      ms: 0,
      tokens: null,
      ok: false
    };
    this.calls.push(step);
    const out = await run();
    step.ms = Math.round(performance.now() - t);
    step.ok = true;
    return out;
  }
}

// Async context, not an argument: every call the turn makes reaches `callAi` through code that
// does not know about the trace, and a call added later is heard without being told. A tool's
// handler runs on its own request, outside the turn's context, so a call it made is not heard.
const open = new AsyncLocalStorage<CallLog>();

/** Runs `fn` with every `callAi` it makes, at any depth, heard by `log`. */
export const withCallLog = <T>(log: CallLog, fn: () => Promise<T>): Promise<T> => open.run(log, fn);

/** The log hearing the calls made here, if one is open. */
export const callLog = (): CallLog | undefined => open.getStore();

/**
 * Runs `fn` heard by no log. Work a turn only schedules, such as a held rebuild, would otherwise
 * inherit the turn's context through its timer and show as the turn's own call.
 */
export const outsideCallLog = <T>(fn: () => T): T => outsideMetrics(() => open.exit(fn));

/** One streamed event and when it came, a `performance.now()` time. */
export interface Heard {
  at: number;
  event: Record<string, unknown>;
}

// Only the provider's final usage counts. Codex includes cache reads in input_tokens.
// Claude and Antigravity report cache reads and writes separately.
export function tokenCounts(
  usage: unknown,
  cli: 'claude' | 'grok' | 'codex' | 'agy' | 'acp' | 'ollama' | 'lmstudio',
  includeCache = false
): TokenCounts {
  if (!usage || typeof usage !== 'object') return { tokens: null };
  const u = usage as Record<string, unknown>;
  const count = (v: unknown) =>
    typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 2147483647 ? v : undefined;
  const input = count(u.input_tokens) ?? count(u.prompt_tokens);
  const output = count(u.output_tokens) ?? count(u.completion_tokens);
  const read =
    count(u.cached_input_tokens) ?? count(u.cache_read_input_tokens) ?? count(u.cache_read_tokens);
  const write = count(u.cache_creation_input_tokens) ?? count(u.cache_write_tokens);
  const cache =
    cli === 'codex'
      ? 0
      : cli === 'agy' || cli === 'acp'
        ? (read ?? 0) + (write ?? 0)
        : (count(u.cache_creation_input_tokens) ?? 0) + (count(u.cache_read_input_tokens) ?? 0);
  const known = (input ?? 0) + cache + (output ?? 0);
  const total = count(u.total_tokens);
  if (known > 2147483647) return { tokens: null };
  return {
    tokens:
      total === undefined && input === undefined && output === undefined && !cache
        ? null
        : Math.max(known, total ?? 0),
    ...(cli === 'acp' &&
    typeof u.cost_usd === 'number' &&
    Number.isFinite(u.cost_usd) &&
    u.cost_usd >= 0
      ? { costUsd: u.cost_usd }
      : {}),
    ...(!includeCache || read === undefined ? {} : { cacheReadTokens: read }),
    ...(!includeCache || write === undefined ? {} : { cacheWriteTokens: write }),
    ...(input === undefined && !cache ? {} : { inputTokens: (input ?? 0) + cache }),
    ...(output === undefined ? {} : { outputTokens: output })
  };
}

type Block = Record<string, unknown>;

const blocksOf = (event: Record<string, unknown>): Block[] => {
  const content = (event.message as { content?: unknown } | undefined)?.content;
  return Array.isArray(content) ? (content as Block[]) : [];
};

/** A tool result's words: a string, or its text blocks joined. */
function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return (content as Block[])
    .map((c) => (typeof c.text === 'string' ? c.text : ''))
    .filter(Boolean)
    .join('\n');
}

/** What a run's steps take from the call they ran in. */
export interface StepsCall {
  start: number;
  model: string | null;
  effort: string | null;
  since: (t: number) => number;
}

/** A tool call as the AI made it: its name and arguments, its answer filled in when it comes. */
const toolStep = (name: string, input: unknown, at: number, call: StepsCall): TracedCall => ({
  kind: 'tool',
  part: 'tools',
  purpose: name,
  label: name,
  model: null,
  effort: null,
  at: call.since(at),
  ms: 0,
  tokens: null,
  prompt: JSON.stringify(input ?? {}, null, 2),
  ok: true
});

/** A model request read from a run's stream; `given` is what came back to it since the last one. */
const modelStep = (
  n: number,
  model: string | null,
  ready: number,
  given: string[],
  call: StepsCall
): TracedCall => ({
  kind: 'model',
  part: 'answer',
  purpose: 'model',
  label: `Model request ${n}`,
  model,
  effort: call.effort,
  at: call.since(ready),
  ms: 0,
  tokens: null,
  ...(given.length ? { prompt: given.join('\n\n') } : {}),
  response: '',
  ok: true
});

const addTo = (step: TracedCall, said: string) => {
  if (said) step.response = step.response ? `${step.response}\n\n${said}` : said;
};

/**
 * The model requests and tool calls inside one Claude run, in order, from its stream: a request is
 * its assistant messages until the tools answer, a tool call runs from its call to its result. A
 * request's prompt is what the tools gave back since the last one, the new part of what it read.
 */
export function claudeSteps(heard: readonly Heard[], call: StepsCall): TracedCall[] {
  const steps: TracedCall[] = [];
  const tools = new Map<string, { step: TracedCall; t: number }>();
  let request: TracedCall | null = null;
  let id: unknown;
  // When the model's input was whole: the call's start, then each tool result.
  let ready = call.start;
  let given: string[] = [];
  let n = 0;
  for (const { at, event } of heard) {
    if (event.type === 'assistant') {
      // An event with no message still counts: tracing never fails the call it hears.
      const message = (event.message ?? {}) as { id?: unknown; model?: unknown; usage?: unknown };
      // One request's blocks come as one assistant event each, with the message's id.
      if (!request || (message.id !== undefined && message.id !== id)) {
        const model = typeof message.model === 'string' ? message.model : call.model;
        request = modelStep(++n, model, ready, given, call);
        steps.push(request);
        given = [];
        id = message.id;
      }
      request.ms = Math.round(at - ready);
      request.tokens = tokenCounts(message.usage, 'claude').tokens ?? request.tokens;
      for (const b of blocksOf(event)) {
        if (b.type === 'text' && typeof b.text === 'string') addTo(request, b.text);
        if (b.type === 'thinking' && typeof b.thinking === 'string' && b.thinking)
          addTo(request, `Thinking: ${b.thinking}`);
        if (b.type !== 'tool_use') continue;
        addTo(request, `Calls ${String(b.name)} ${JSON.stringify(b.input ?? {})}`);
        const step = toolStep(String(b.name), b.input, at, call);
        steps.push(step);
        tools.set(String(b.id), { step, t: at });
      }
    } else if (event.type === 'user') {
      request = null;
      for (const b of blocksOf(event)) {
        if (b.type !== 'tool_result') continue;
        const tool = tools.get(String(b.tool_use_id));
        const text = resultText(b.content);
        if (tool) {
          tool.step.response = text;
          tool.step.ms = Math.round(at - tool.t);
          tool.step.ok = b.is_error !== true;
        }
        given.push(`${tool?.step.label ?? 'A tool'} gave back:\n${text}`);
        ready = at;
      }
    }
  }
  return steps;
}

/**
 * The same from one Codex run's `--json` events: what it reasoned and wrote between tool calls is
 * one model request, and an MCP tool call runs from its start to its end. Codex reports tokens
 * only for the whole turn, so a request's are not known.
 */
export function codexSteps(heard: readonly Heard[], call: StepsCall): TracedCall[] {
  const steps: TracedCall[] = [];
  const tools = new Map<string, { step: TracedCall; t: number }>();
  let request: TracedCall | null = null;
  let ready = call.start;
  let given: string[] = [];
  let n = 0;
  for (const { at, event } of heard) {
    const item = event.item as Record<string, unknown> | undefined;
    if (!item) continue;
    if (item.type === 'mcp_tool_call') {
      request = null;
      const id = String(item.id);
      const name = `${String(item.server)}.${String(item.tool)}`;
      const seen = tools.get(id) ?? { step: toolStep(name, item.arguments, at, call), t: at };
      if (!tools.has(id)) steps.push(seen.step);
      tools.set(id, seen);
      if (event.type !== 'item.completed') continue;
      const result = item.result as { content?: unknown } | null | undefined;
      const error = item.error as { message?: unknown } | null | undefined;
      seen.step.response = result ? resultText(result.content) : String(error?.message ?? '');
      seen.step.ms = Math.round(at - seen.t);
      seen.step.ok = item.status !== 'failed' && !error;
      given.push(`${name} gave back:\n${seen.step.response}`);
      ready = at;
    } else if (
      event.type === 'item.completed' &&
      (item.type === 'agent_message' || item.type === 'reasoning')
    ) {
      if (!request) {
        request = modelStep(++n, call.model, ready, given, call);
        steps.push(request);
        given = [];
      }
      request.ms = Math.round(at - ready);
      const text = typeof item.text === 'string' ? item.text : '';
      addTo(request, item.type === 'reasoning' && text ? `Thinking: ${text}` : text);
    }
  }
  return steps;
}
