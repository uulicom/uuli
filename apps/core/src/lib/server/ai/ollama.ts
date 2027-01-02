// Local Ollama HTTP driver: talks strictly to http://127.0.0.1:11434 via local-http.ts,
// discovers chat-capable models (filtering out embedding-only models), resolves real context
// lengths for options.num_ctx, streams responses and bridges Ollama tool_calls into Uuli's
// authenticated localCatalog (/mcp/local) tools.
import { record } from '../diagnostics.ts';
import type { Fields } from '../diagnostic-events.ts';
import { here } from '../words.ts';
import { readFileSync } from 'node:fs';
import type { TokenCounts, ToolUse } from '@uuli/contract';
import type { ModelOption } from '../../chats/models.ts';
import { LIVE_SERVER } from '../agent-tools.ts';
import type { LiveTurn } from '../live/turn.ts';
import { listLmStudioModels, streamLmStudio } from './lmstudio.ts';
import { compactSchema } from '../tool-schema.ts';
import { localStops, type LocalStop } from './local-stop.ts';
import { LIVE_TOOLS, type LiveTool } from './purposes.ts';
import {
  localCatalog,
  matchingTools,
  type LocalCatalog,
  type LocalReply
} from './local-catalog.ts';
import {
  isEmbeddingModelName,
  localFetch,
  readNdjsonStream,
  type LocalHttpTransport
} from './local-http.ts';
import type { TurnTime } from './turn-time.ts';

import { questionInstruction } from './questions.ts';
export const OLLAMA_BASE_URL = 'http://127.0.0.1:11434';
export const OLLAMA_DEFAULT_CTX = 32_768;
export const OLLAMA_MIN_CTX = 8_192;
export const OLLAMA_MAX_CTX = 65_536;
const MODELS_TTL_MS = 30_000;
const PROBE_MS = 2_500;
// Last resort for broken servers that never report context usage or stop.
const EMERGENCY_TOOL_CALLS = 1024;

export interface OllamaModelInfo {
  id: string;
  label: string;
  contextLength: number;
  capabilities: string[];
  supportsTools: boolean;
  supportsThinking: boolean;
  parameterSize?: string;
}

let testTransport: LocalHttpTransport | null = null;
let cache: { at: number; models: OllamaModelInfo[] } | null = null;
const contextByModel = new Map<string, number>();

/** For tests: swap the loopback HTTP transport and reset caches. */
export function useOllamaTransport(transport: LocalHttpTransport | null): void {
  testTransport = transport;
  cache = null;
  contextByModel.clear();
}

function asObj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function positiveInt(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : null;
}

/** Clamps a model's reported context length into a safe Ollama `num_ctx` value. */
export function clampOllamaCtx(reported: number | null | undefined): number {
  if (!reported || reported <= 0) return OLLAMA_DEFAULT_CTX;
  return Math.min(reported, OLLAMA_MAX_CTX);
}

/** Formats a friendly dropdown label such as `gpt-oss:20b (20.9B)`. */
export function formatOllamaLabel(name: string, parameterSize?: string): string {
  const clean = name.endsWith(':latest') ? name.slice(0, -':latest'.length) : name;
  return parameterSize ? `${clean} (${parameterSize})` : clean;
}

/** Returns true when an Ollama model is embedding-only and must not appear in chat pickers. */
export function isEmbeddingOnlyModel(
  name: string,
  capabilities: readonly string[],
  family?: string
): boolean {
  if (capabilities.length > 0) {
    return !capabilities.includes('completion');
  }
  return isEmbeddingModelName(name, family);
}

/** Extracts `*.context_length` from `/api/show`'s `model_info` object. */
export function contextFromShow(showJson: Record<string, unknown>): {
  contextLength: number | null;
  capabilities: string[];
} {
  const info = asObj(showJson.model_info);
  let ctx: number | null = null;
  for (const [k, v] of Object.entries(info)) {
    if (k.endsWith('.context_length') || k === 'context_length') {
      const n = positiveInt(v);
      if (n && (!ctx || n > ctx)) ctx = n;
    }
  }
  if (!ctx) {
    const details = asObj(showJson.details);
    ctx = positiveInt(details.context_length);
  }
  const caps = Array.isArray(showJson.capabilities)
    ? showJson.capabilities.filter((c): c is string => typeof c === 'string')
    : [];
  return { contextLength: ctx, capabilities: caps };
}

async function fetchShow(model: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
  try {
    const res = await localFetch(
      `${OLLAMA_BASE_URL}/api/show`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model }),
        signal: signal ?? AbortSignal.timeout(PROBE_MS)
      },
      testTransport
    );
    if (!res.ok) return {};
    return asObj(await res.json());
  } catch {
    return {};
  }
}

/**
 * Queries `GET http://127.0.0.1:11434/api/tags` (and `POST /api/show` when metadata is missing),
 * filters out embedding-only models, and caches each chat model's context length and capabilities.
 */
export async function listOllamaModels(
  opts: { fresh?: boolean; signal?: AbortSignal; strict?: boolean } = {}
): Promise<OllamaModelInfo[]> {
  opts.signal?.throwIfAborted();
  if (!opts.fresh && cache && Date.now() - cache.at < MODELS_TTL_MS) return cache.models;
  try {
    const timer = AbortSignal.timeout(PROBE_MS);
    const probe = opts.signal ? AbortSignal.any([timer, opts.signal]) : timer;
    const res = await localFetch(
      `${OLLAMA_BASE_URL}/api/tags`,
      { method: 'GET', signal: probe },
      testTransport
    );
    if (!res.ok) throw Error('Ollama is unavailable.');
    const data = asObj(await res.json());
    const rawList = Array.isArray(data.models) ? data.models : [];
    const results: OllamaModelInfo[] = [];
    for (const item of rawList) {
      const entry = asObj(item);
      const id =
        typeof entry.name === 'string'
          ? entry.name
          : typeof entry.model === 'string'
            ? entry.model
            : '';
      if (!id) continue;
      const details = asObj(entry.details);
      const family = typeof details.family === 'string' ? details.family : undefined;
      const parameterSize =
        typeof details.parameter_size === 'string' && details.parameter_size
          ? details.parameter_size
          : undefined;
      let capabilities = Array.isArray(entry.capabilities)
        ? entry.capabilities.filter((c): c is string => typeof c === 'string')
        : [];
      let ctx = positiveInt(details.context_length);
      if (ctx === null || capabilities.length === 0) {
        const shown = contextFromShow(await fetchShow(id, probe));
        opts.signal?.throwIfAborted();
        if (ctx === null && shown.contextLength !== null) ctx = shown.contextLength;
        if (capabilities.length === 0 && shown.capabilities.length > 0)
          capabilities = shown.capabilities;
      }
      if (isEmbeddingOnlyModel(id, capabilities, family)) continue;
      const clampedCtx = clampOllamaCtx(ctx);
      contextByModel.set(id, clampedCtx);
      results.push({
        id,
        label: formatOllamaLabel(id, parameterSize),
        contextLength: clampedCtx,
        capabilities,
        supportsTools: capabilities.length === 0 || capabilities.includes('tools'),
        supportsThinking: capabilities.includes('thinking'),
        parameterSize
      });
    }
    cache = { at: Date.now(), models: results };
    return results;
  } catch (error) {
    if (opts.strict) throw error;
    return [];
  }
}

/** Converts discovered Ollama chat models into Uuli's ModelPicker options. */
export async function discoverOllamaOptions(fresh = false, strict = false): Promise<ModelOption[]> {
  const models = await listOllamaModels({ fresh, strict });
  return models.map((m) => ({
    id: m.id,
    label: m.label,
    efforts: m.supportsThinking ? ['low', 'medium', 'high'] : [],
    defaultEffort: ''
  }));
}

/** Returns the cached `num_ctx` for `model`, querying `/api/show` if not cached yet. */
export async function resolveOllamaContext(model: string, signal?: AbortSignal): Promise<number> {
  const known = contextByModel.get(model);
  if (known) return known;
  const listed = await listOllamaModels({ signal });
  const match = listed.find((m) => m.id === model);
  if (match) return match.contextLength;
  const shown = contextFromShow(await fetchShow(model, signal));
  const ctx = clampOllamaCtx(shown.contextLength);
  contextByModel.set(model, ctx);
  return ctx;
}

/** Checks whether Ollama is reachable on loopback and has at least one chat-capable model. */
export async function ollamaReady(): Promise<{
  ok: boolean;
  reachable: boolean;
  models: number;
  message?: string;
}> {
  try {
    const res = await localFetch(
      `${OLLAMA_BASE_URL}/api/tags`,
      { method: 'GET', signal: AbortSignal.timeout(PROBE_MS) },
      testTransport
    );
    if (!res.ok) {
      return {
        ok: false,
        reachable: false,
        models: 0,
        message: `Start Ollama on this ${here.computer}, then choose Connect again.`
      };
    }
    const models = await listOllamaModels({ fresh: true });
    if (!models.length) {
      return {
        ok: false,
        reachable: true,
        models: 0,
        message:
          'Ollama is running, but no chat model is installed yet. Pull a model and try again.'
      };
    }
    return { ok: true, reachable: true, models: models.length };
  } catch {
    return {
      ok: false,
      reachable: false,
      models: 0,
      message: `Start Ollama on this ${here.computer}, then choose Connect again.`
    };
  }
}

export interface LocalMessage {
  tool_call_id?: string;
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  images?: string[];
  tool_calls?: LocalToolCall[];
  tool_name?: string;
}

interface LocalToolCall {
  id?: string;
  function?: {
    name?: string;
    arguments?: Record<string, unknown> | string;
  };
}

export interface LocalTurn {
  provider: 'ollama' | 'lmstudio';
  system: string;
  prompt: string;
  pictures: { path: string }[];
  live?: LiveTurn;
  schema: Record<string, unknown> | null;
  model?: string;
  effort?: string;
  ms: number;
  signal?: AbortSignal;
  turnTime?: TurnTime;
  onEvent?: (event: Record<string, unknown>) => void;
}

const loader = 'load_uuli_tools';
// A successful call can change the state behind a read or fix a precondition.
// Never replay an uncertain change or a declined request.
function canRetryAfterProgress(
  live: LiveTurn | undefined,
  name: string,
  args: Record<string, unknown>,
  text: string,
  meta: LocalReply['_meta']
) {
  if (/declined|do not retry|do not ask again/i.test(text)) return false;
  if (name === 'folder_settings') return args.action === 'inspect' || args.action === 'lookup_cli';
  if (name === 'dev_server')
    return (
      args.action === 'logs' ||
      args.action === 'status' ||
      ((args.action === 'start' || args.action === 'restart') &&
        meta?.['uuli/launchPrecondition'] === true)
    );
  if (name === 'connection_call') {
    const tool = live?.connections
      ?.find((a) => a.slug === args.connection)
      ?.tools.find((t) => t.name === args.tool);
    return (tool?.accessOverride ?? tool?.access) === 'read';
  }
  // Only these edit preconditions fail before a change can be applied.
  if (name === 'edit_file')
    return /^(old_text is (not )?in the file|There is no file there\.)/.test(text);
  return (
    name === loader ||
    (name !== 'run_command' &&
      name !== 'run_check' &&
      Object.hasOwn(LIVE_TOOLS, name) &&
      LIVE_TOOLS[name as LiveTool].does === 'read')
  );
}
function localFunction(tool: LocalCatalog['spec']['tools'][number]) {
  return {
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: compactSchema(tool.inputSchema)
    }
  };
}

export type LocalTurnResult<T> = (
  { ok: true; value: T } | { ok: false; why: LocalStop | 'failed' | 'timeout' | 'unreadable' }
) &
  TokenCounts & { toolsUsed?: ToolUse[] | null; modelUsed?: string };

function callKey(name: string, args: Record<string, unknown>) {
  return JSON.stringify([name, args], (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((k) => [k, value[k]])
        )
      : value
  );
}

function parseToolArgs(raw: unknown): Record<string, unknown> | null {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
        return parsed as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  return raw === undefined ? {} : null;
}

function resultBlocksToText(content?: { type: string; text?: string }[]): string {
  if (!Array.isArray(content)) return '';
  return content
    .map((b) => (typeof b.text === 'string' ? b.text : ''))
    .filter(Boolean)
    .join('\n');
}

function isChatAnswerSchema(schema: Record<string, unknown> | null): boolean {
  if (!schema) return false;
  const props = asObj(schema.properties);
  return (
    Object.hasOwn(props, 'answer') &&
    asObj(props.answer).type === 'string' &&
    (!Array.isArray(schema.required) ||
      schema.required.every((k) => k === 'answer' || k === 'sources'))
  );
}

/** Parses JSON directly or from a fenced ```json block. */
function tryParseJson(text: string): unknown | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
    if (fenced?.[1]) {
      try {
        return JSON.parse(fenced[1].trim());
      } catch {
        return undefined;
      }
    }
    return undefined;
  }
}

// Shared loop for the two local wire formats. Never call a tool from a partial response.
export async function localTurn<T>(t: LocalTurn): Promise<LocalTurnResult<T>> {
  const timeout = new AbortController();
  let timedOut = false;
  const expire = () => {
    timedOut = true;
    timeout.abort();
  };
  const timer = t.turnTime ? undefined : setTimeout(expire, t.ms);
  t.turnTime?.start(expire);
  const signal = AbortSignal.any([
    timeout.signal,
    ...(t.signal ? [t.signal] : []),
    ...(t.live ? [t.live.signal] : [])
  ]);

  let currentRound = 0;
  type Issue = Fields<'ai.localIssue'>['kind'];
  let issue: Issue = 'network';
  let recovered = false;
  function report(kind: Issue, outcome: 'failed' | 'recovered' = 'failed') {
    record(
      'ai.localIssue',
      {
        provider: t.provider === 'lmstudio' ? 'lmstudio' : 'ollama',
        kind,
        round: currentRound,
        outcome
      },
      'warn'
    );
  }
  try {
    const studio = t.provider === 'lmstudio';
    const available = studio
      ? await listLmStudioModels(signal)
      : await listOllamaModels({ signal });
    signal.throwIfAborted();
    const model = t.model?.trim() || available[0]?.id;
    const selected = available.find((m) => m.id === model);
    if (!model || (studio && !selected)) return { ok: false, why: 'failed', tokens: null };
    const numCtx =
      selected?.contextLength ?? (studio ? undefined : await resolveOllamaContext(model, signal));
    const images = t.pictures.length
      ? t.pictures.map((p) => readFileSync(p.path).toString('base64'))
      : undefined;

    const messages: LocalMessage[] = [
      ...(t.system ? [{ role: 'system' as const, content: t.system }] : []),
      { role: 'user', content: t.prompt, ...(images ? { images } : {}) }
    ];

    const toolCounts = new Map<string, ToolUse>();
    let totalInput = 0;
    let totalOutput = 0;
    let sawTokens = false;
    let finalText = '';
    let started = false;
    let callSeq = 0;

    const emit = (ev: Record<string, unknown>) => {
      t.onEvent?.(ev);
    };

    const failures = new Map<string, { count: number; retryAfterProgress: boolean }>();
    let attempts = 0;
    const stopped = (why: LocalStop): LocalTurnResult<T> => {
      if (why !== 'local-catalog')
        report(
          why === 'local-incomplete'
            ? 'incomplete'
            : why === 'local-limit'
              ? 'context'
              : why === 'local-repeat'
                ? 'tool_repeat'
                : why === 'local-tool-limit'
                  ? 'tool_limit'
                  : 'tool_args'
        );
      emit({ type: 'result', is_error: true, result: localStops[why] });
      return {
        ok: false,
        why,
        tokens: sawTokens ? totalInput + totalOutput : null,
        inputTokens: totalInput,
        outputTokens: totalOutput,
        toolsUsed: [...toolCounts.values()],
        modelUsed: model
      };
    };
    let catalog: LocalCatalog | undefined;
    if (t.live && selected?.supportsTools !== false) {
      try {
        catalog = await localCatalog(t.live, t.live.localCoding);
      } catch {
        signal.throwIfAborted();
        return stopped('local-catalog');
      }
    }
    const tools = catalog?.spec.tools ?? [];
    if (tools.some((t) => t.name === 'ask_question') && t.live) {
      const rule = questionInstruction(t.live.agent.cli, true);
      if (messages[0].role === 'system') messages[0].content += '\n\n' + rule;
      else messages.unshift({ role: 'system', content: rule });
    }
    const deferred = tools.filter((tool) => tool.deferLoading);
    const functions = tools.filter((tool) => !tool.deferLoading).map(localFunction);
    const loaded = new Set(functions.map((entry) => entry.function.name));
    if (deferred.length)
      functions.push({
        type: 'function',
        function: {
          name: loader,
          description:
            'Load tools by name or keyword before calling them. Available: ' +
            deferred.map((t) => t.name).join(', '),
          parameters: {
            type: 'object',
            properties: { query: { type: 'string' } },
            required: ['query'],
            additionalProperties: false
          }
        }
      });
    function load(query: unknown) {
      // Match eager names too, so "read a file" cannot load unrelated read tools.
      const matches = matchingTools(tools, query);
      for (const tool of matches) {
        if (!loaded.has(tool.name)) functions.push(localFunction(tool));
        loaded.add(tool.name);
      }
      return {
        isError: !matches.length,
        content: [
          {
            type: 'text',
            text: matches.length
              ? 'Available: ' + matches.map((t) => t.name).join(', ')
              : 'Choose a name listed by load_uuli_tools.'
          }
        ]
      };
    }
    const hasTools = functions.length > 0;
    if (loaded.has('request_permission')) {
      const rule =
        'Use request_permission for missing permissions instead of a JSON permissions field. In Plan mode request switchToAsk for edits. Use available tools first and respect refusals.';
      if (messages[0].role === 'system') messages[0].content += '\n\n' + rule;
      else messages.unshift({ role: 'system', content: rule });
    }
    for (let round = 0; ; round++) {
      currentRound = round;
      issue = 'network';
      if (signal.aborted) break;
      const body: Record<string, unknown> = {
        model,
        messages,
        stream: true,
        options: { num_ctx: numCtx }
      };
      if (hasTools) body.tools = functions;
      // Avoid Ollama grammar-constrained JSON format while tool_calls are active.
      if (t.schema && !hasTools) body.format = t.schema;
      if (t.effort && ['low', 'medium', 'high'].includes(t.effort)) body.think = t.effort;

      let roundText = '';
      let complete = false;
      let invalidCall = false;
      let exhausted = false;
      const roundToolCalls: LocalToolCall[] = [];
      const accept = (chunk: Record<string, unknown>) => {
        if (chunk.invalidCall) invalidCall = true;
        if (chunk.error) {
          issue = 'chunk';
          throw Error('Local model reported an error.');
        }
        if (!started) {
          started = true;
          emit({ type: 'stream_event', event: { type: 'message_start' } });
        }
        const msg = asObj(chunk.message);
        if (typeof msg.thinking === 'string' && msg.thinking) {
          emit({
            type: 'stream_event',
            event: {
              type: 'content_block_start',
              index: round,
              content_block: { type: 'thinking' }
            }
          });
        }
        if (typeof msg.content === 'string' && msg.content) {
          roundText += msg.content;
          emit({
            type: 'stream_event',
            event: {
              type: 'content_block_delta',
              index: round,
              delta: { type: 'text_delta', text: msg.content }
            }
          });
        }
        if (Array.isArray(msg.tool_calls)) {
          for (const tc of msg.tool_calls) {
            if (tc && typeof tc === 'object') roundToolCalls.push(tc as LocalToolCall);
            else invalidCall = true;
          }
        }
        if (chunk.done === true) {
          const pCount = positiveInt(chunk.prompt_eval_count);
          const eCount = positiveInt(chunk.eval_count);
          complete = true;
          exhausted =
            chunk.done_reason === 'length' || (!!numCtx && (pCount ?? 0) + (eCount ?? 0) >= numCtx);
          if (pCount !== null) {
            totalInput += pCount;
            sawTokens = true;
          }
          if (eCount !== null) {
            totalOutput += eCount;
            sawTokens = true;
          }
        }
      };
      if (studio) await streamLmStudio(body, signal, accept);
      else {
        const res = await localFetch(
          `${OLLAMA_BASE_URL}/api/chat`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
            signal
          },
          testTransport
        );
        if (!res.ok || !res.body) {
          report('http');
          return { ok: false, why: 'failed', tokens: null, modelUsed: model };
        }

        issue = 'stream';
        await readNdjsonStream(res.body, accept, signal);
      }

      if (signal.aborted) break;
      if (!complete) return stopped('local-incomplete');
      if (exhausted) return stopped('local-limit');
      if (invalidCall) return stopped('local-invalid-call');
      if (roundToolCalls.length && !catalog) return stopped('local-no-tools');

      if (roundToolCalls.length > 0 && catalog) {
        // Validate the whole batch before the first call can change anything.
        const calls = [];
        for (const tc of roundToolCalls) {
          const fn = tc.function;
          const args = parseToolArgs(fn?.arguments);
          if (typeof fn?.name !== 'string' || !fn.name || !args)
            return stopped('local-invalid-call');
          calls.push({ id: tc.id, toolName: fn.name, args });
        }
        messages.push({
          role: 'assistant',
          content: roundText,
          tool_calls: roundToolCalls
        });
        for (const { id: callId, toolName, args } of calls) {
          if (signal.aborted) break;
          const keyForCall = callKey(toolName, args);
          const previous = failures.get(keyForCall);
          if (previous) recovered = true;
          if (previous && previous.count >= 3) return stopped('local-repeat');
          if (++attempts > EMERGENCY_TOOL_CALLS) return stopped('local-tool-limit');
          const id = callId || `ollama-call-${++callSeq}`;
          const mcpName = `mcp__${LIVE_SERVER}__${toolName}`;
          emit({
            type: 'assistant',
            message: { content: [{ type: 'tool_use', id, name: mcpName, input: args }] }
          });
          t.turnTime?.activity('tool');
          const reply: LocalReply = previous
            ? {
                isError: true,
                content: [
                  {
                    type: 'text',
                    text: 'This request already failed. Inspect the schema with connection_tools and change the arguments. Never retry a declined or uncertain write.'
                  }
                ]
              }
            : toolName === loader && deferred.length
              ? load(args.query)
              : await catalog.call(toolName, args, signal);
          const replyText = resultBlocksToText(reply.content);
          const failed = reply.isError === true;
          if (failed) {
            if (previous) previous.count++;
            else
              failures.set(keyForCall, {
                count: 1,
                retryAfterProgress: canRetryAfterProgress(
                  t.live,
                  toolName,
                  args,
                  replyText,
                  reply._meta
                )
              });
          } else if (toolName !== loader) {
            for (const [key, failure] of failures)
              if (failure.retryAfterProgress) failures.delete(key);
          }
          emit({
            type: 'user',
            message: {
              content: [
                { type: 'tool_result', tool_use_id: id, is_error: failed, content: replyText }
              ]
            }
          });
          const key = JSON.stringify([LIVE_SERVER, toolName]);
          const row = toolCounts.get(key) ?? { server: LIVE_SERVER, tool: toolName, n: 0, done: 0 };
          row.n++;
          if (!failed) row.done = (row.done ?? 0) + 1;
          toolCounts.set(key, row);
          messages.push({
            role: 'tool',
            ...(studio ? { tool_call_id: id } : { tool_name: toolName }),
            content: replyText
          });
        }
        continue;
      }

      finalText = roundText.trim();
      break;
    }

    if (timedOut) return { ok: false, why: 'timeout', tokens: null, modelUsed: model };
    if (signal.aborted) return { ok: false, why: 'failed', tokens: null, modelUsed: model };

    const tokenData: TokenCounts = sawTokens
      ? {
          tokens: totalInput + totalOutput,
          inputTokens: totalInput,
          outputTokens: totalOutput
        }
      : { tokens: null };
    const toolsUsed: ToolUse[] = [...toolCounts.values()];

    if (recovered && finalText) report('tool_repeat', 'recovered');
    emit({ type: 'result', is_error: false, result: finalText });

    if (t.schema) {
      const parsed = tryParseJson(finalText);
      if (parsed !== undefined && parsed !== null) {
        return {
          ok: true,
          value: parsed as T,
          ...tokenData,
          ...(hasTools ? { toolsUsed } : {}),
          modelUsed: model
        };
      }
      // Graceful non-JSON fallback when tools are active or local model answers a chat in prose.
      if (isChatAnswerSchema(t.schema) && finalText) {
        return {
          ok: true,
          value: { answer: finalText, sources: [] } as T,
          ...tokenData,
          ...(hasTools ? { toolsUsed } : {}),
          modelUsed: model
        };
      }
      return {
        ok: false,
        why: 'unreadable',
        ...tokenData,
        ...(hasTools ? { toolsUsed } : {}),
        modelUsed: model
      };
    }

    if (!finalText) {
      return {
        ok: false,
        why: 'unreadable',
        ...tokenData,
        ...(hasTools ? { toolsUsed } : {}),
        modelUsed: model
      };
    }
    return {
      ok: true,
      value: finalText as T,
      ...tokenData,
      ...(hasTools ? { toolsUsed } : {}),
      modelUsed: model
    };
  } catch (error) {
    if (!signal.aborted)
      report(
        error instanceof SyntaxError
          ? 'chunk'
          : error instanceof Error && error.message === 'LM Studio unavailable.'
            ? 'http'
            : error instanceof Error && error.message === 'LM Studio request failed.'
              ? 'chunk'
              : issue
      );
    if (timedOut) return { ok: false, why: 'timeout', tokens: null };
    return { ok: false, why: 'failed', tokens: null };
  } finally {
    clearTimeout(timer);
    t.turnTime?.stop();
  }
}
