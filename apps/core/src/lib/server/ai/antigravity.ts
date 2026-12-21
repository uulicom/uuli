// Google Antigravity CLI (`agy`) driver: model discovery, isolated print-mode execution,
// streaming NDJSON adaptation, structured output parsing, tool usage accounting and native work.
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { AgentChoice, ToolUse } from '@uuli/contract';
import { isSandboxed, pathList, run } from '@uuli/platform';
import type { ModelOption } from '../../chats/models.ts';
import { LIVE_SERVER, type LiveServer } from '../agent-tools.ts';
import { jsonEvents, parseObject } from './tools-used.ts';
type CliRun = import('./run.ts').CliRun;
type CliRunner = import('./run.ts').CliRunner;
type NativeWork = import('./native-work.ts').NativeWork;

const AGY_EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
const SUFFIX_EFFORT = /-(?:none|low|medium|high|xhigh|max)$/i;

/** Fallback model list used in sandboxes or when `agy models` is unavailable. */
export const AGY_FALLBACK_MODELS: readonly ModelOption[] = [
  { id: 'gemini-4-neon-high', label: 'Gemini Neon (High)', efforts: [], defaultEffort: '' },
  { id: 'gemini-4-neon-xhigh', label: 'Gemini Neon (XHigh)', efforts: [], defaultEffort: '' },
  { id: 'gemini-4-neon-medium', label: 'Gemini Neon (Medium)', efforts: [], defaultEffort: '' },
  { id: 'gemini-4-carbon-high', label: 'Gemini Carbon (High)', efforts: [], defaultEffort: '' },
  { id: 'gemini-4-hydrogen-high', label: 'Gemini Hydrogen (High)', efforts: [], defaultEffort: '' },
  {
    id: 'gemini-pro-orchestrator-neon',
    label: 'Orchestrator (Neon)',
    efforts: ['low', 'medium', 'high', 'xhigh'],
    defaultEffort: ''
  }
];

/**
 * Parses `agy models` stdout lines such as:
 * `gemini-4-neon-high            Gemini Neon (High)`
 * Handles spinner fragments separated by carriage returns.
 */
export function parseAgyModels(stdout: string): ModelOption[] {
  const out: ModelOption[] = [];
  const seen = new Set<string>();
  for (const rawLine of stdout.split('\n')) {
    const cleaned = (rawLine.split('\r').pop() ?? '').trim();
    if (!cleaned || /^fetching\b/i.test(cleaned)) continue;
    const match = /^([a-z0-9][a-z0-9._:/+-]{0,119})\s+(.+)$/i.exec(cleaned);
    if (!match) continue;
    const id = match[1];
    const label = match[2].trim();
    if (!id || !label || seen.has(id) || out.length >= 100) continue;
    seen.add(id);
    const hasSuffix = SUFFIX_EFFORT.test(id);
    out.push({
      id,
      label,
      efforts: hasSuffix ? [] : ['low', 'medium', 'high', 'xhigh'],
      defaultEffort: ''
    });
  }
  return out;
}

const MODELS_TTL_MS = 5 * 60_000;
let modelsCache: { at: number; models: ModelOption[] } | null = null;
type ModelLister = () => Promise<string | null>;
let testLister: ModelLister | null = null;

/** For tests: replace `agy models` discovery and clear the in-memory cache. */
export function useAgyModelLister(lister: ModelLister | null): void {
  testLister = lister;
  modelsCache = null;
}

/** Lists Antigravity models dynamically via `agy models` with an in-memory cache and fallback. */
export async function listAgyModels(): Promise<ModelOption[]> {
  if (modelsCache && Date.now() - modelsCache.at < MODELS_TTL_MS) return modelsCache.models;
  let stdout: string | null = null;
  if (testLister) {
    stdout = await testLister().catch(() => null);
  } else if (!isSandboxed()) {
    const path = await pathList();
    const res = await run('agy', ['models'], {
      env: { ...process.env, PATH: path },
      timeoutMs: 10_000,
      maxBuffer: 256 * 1024
    });
    if (res.ok) stdout = res.stdout;
  }
  const parsed = stdout ? parseAgyModels(stdout) : [];
  if (parsed.length) {
    modelsCache = { at: Date.now(), models: parsed };
    return parsed;
  }
  return AGY_FALLBACK_MODELS.map((m) => ({ ...m, efforts: [...m.efforts] }));
}

export function agyEffort(value?: string): string | undefined {
  return value && (AGY_EFFORTS as readonly string[]).includes(value) ? value : undefined;
}

export interface AgyTurn {
  agent: AgentChoice;
  cwd: string;
  system: string;
  prompt: string;
  pictures: { path: string }[];
  search: boolean;
  live?: LiveServer;
  native?: NativeWork;
  schema: string | null;
  model?: string;
  effort?: string;
  ms: number;
  signal?: AbortSignal;
  turnTime?: CliRun['turnTime'];
  onLine?: CliRun['onLine'];
}

/**
 * Runs one Antigravity CLI turn in print mode (`agy -p --output-format stream-json`).
 * Non-native calls run isolated in `cwd` with `--sandbox --no-server --disable-slash-commands`,
 * session-only `--settings` and a private `.agents/mcp_config.json` when Uuli turn tools are on.
 * Never mutates `~/.gemini/antigravity-cli/settings.json`.
 */
export async function agyTurn(t: AgyTurn, runCli: CliRunner) {
  const { cwd, agent, signal, live, native } = t;
  const settingsPath = join(cwd, 'agy-settings.json');
  const sessionSettings: Record<string, unknown> = {
    agentMode: native ? 'auto' : live ? 'auto' : 'plan'
  };
  writeFileSync(settingsPath, JSON.stringify(sessionSettings), { flag: 'wx', mode: 0o600 });

  if (live && !native) {
    const agentsDir = join(cwd, '.agents');
    mkdirSync(agentsDir, { mode: 0o700, recursive: true });
    writeFileSync(
      join(agentsDir, 'mcp_config.json'),
      JSON.stringify({
        mcpServers: {
          [LIVE_SERVER]: {
            serverUrl: live.url,
            headers: { Authorization: 'Bearer ' + live.token }
          }
        }
      }),
      { flag: 'wx', mode: 0o600 }
    );
  }

  let schemaPath: string | undefined;
  if (t.schema) {
    schemaPath = join(cwd, 'schema.json');
    writeFileSync(schemaPath, t.schema, { flag: 'wx', mode: 0o600 });
  }

  // Stage attached pictures inside the private call directory so sandboxed agy can inspect them.
  const stagedPictures: string[] = [];
  if (t.pictures.length) {
    const picDir = join(cwd, 'attachments');
    mkdirSync(picDir, { mode: 0o700, recursive: true });
    for (const [i, pic] of t.pictures.entries()) {
      const dest = join(picDir, `${i + 1}-${basename(pic.path)}`);
      copyFileSync(pic.path, dest);
      stagedPictures.push(dest);
    }
  }

  const args: string[] = ['-p', '--output-format', 'stream-json', '--settings', settingsPath];
  if (native) {
    args.push('--mode', 'auto');
    if (native.thread?.resume) args.push('--conversation', native.thread.resume);
  } else {
    args.push('--no-server', '--disable-slash-commands', '--sandbox');
    if (live) {
      args.push('--mode', 'auto', '--dangerously-skip-permissions');
    } else if (t.search) {
      args.push('--mode', 'plan');
    } else {
      args.push('--mode', 'plan');
    }
  }
  if (t.model) args.push('--model', t.model);
  const effort = agyEffort(t.effort);
  if (effort) args.push('--effort', effort);
  if (schemaPath) args.push('--json-schema', schemaPath);

  const pictureNote = stagedPictures.length
    ? `\n\nAttached images:\n${stagedPictures.map((p) => `- ${p}`).join('\n')}`
    : '';
  const body = native?.thread?.resume
    ? `${native.thread.prompt}${pictureNote}`
    : `${t.system}\n\n${t.prompt}${pictureNote}`;

  return await runCli({
    cli: 'agy',
    agent,
    native,
    cwd,
    args,
    input: body,
    ms: t.ms,
    signal,
    turnTime: t.turnTime,
    onLine: t.onLine
  });
}

function asObj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function normalizeAgyToolName(step: Record<string, unknown>): string {
  const server = str(step.mcp_server_name) || str(step.server);
  const mcpTool = str(step.mcp_tool_name);
  if (server && mcpTool) return `mcp__${server}__${mcpTool}`;
  const raw = str(step.tool_name) || str(step.name) || str(step.step_type);
  if (raw.startsWith('mcp__')) return raw;
  return raw || 'tool';
}

const NON_TOOL_STEPS = new Set([
  '',
  'user_input',
  'agent_response',
  'thinking',
  'thought',
  'finish',
  'text_response',
  'status'
]);

/**
 * Adapts Antigravity's `stream-json` NDJSON events (`init`, `step_update`, `result`) into
 * normalized Claude-shaped events so `AnswerProgress`, `TurnTime`, `turn-metrics` and `call-log`
 * stream live text, thinking and tool steps identically across providers.
 */
export function agyStreamAdapter(
  onNormalized: (event: Record<string, unknown>) => void,
  opts: { structured?: boolean; onConversationId?: (id: string) => void } = {}
): (rawLine: string) => void {
  const activeTools = new Set<string>();
  let sawStart = false;
  return (rawLine: string) => {
    const raw = parseObject(rawLine);
    if (!raw) return;
    // Allow tests or drivers that already emit normalized events to pass through cleanly.
    if (typeof raw.type === 'string' && !raw.event) {
      onNormalized(raw);
      return;
    }
    const kind = str(raw.event);
    if (kind === 'init') {
      const convId = str(raw.conversation_id) || str(asObj(raw.init).conversation_id);
      if (convId) opts.onConversationId?.(convId);
      if (!sawStart) {
        sawStart = true;
        onNormalized({ type: 'stream_event', event: { type: 'message_start' } });
      }
      return;
    }
    if (kind === 'step_update') {
      const step = asObj(raw.step_update);
      const convId = str(step.conversation_id);
      if (convId) opts.onConversationId?.(convId);
      const stepIndex = typeof step.step_index === 'number' ? step.step_index : 0;
      const stepType = str(step.step_type).toLowerCase();
      const state = str(step.state).toUpperCase();
      if (!sawStart) {
        sawStart = true;
        onNormalized({ type: 'stream_event', event: { type: 'message_start' } });
      }
      const thinking = str(step.thinking_delta) || str(step.thought_delta);
      if (thinking || stepType === 'thinking' || stepType === 'thought') {
        onNormalized({
          type: 'stream_event',
          event: {
            type: 'content_block_start',
            index: stepIndex,
            content_block: { type: 'thinking' }
          }
        });
      }
      const delta = str(step.text_delta);
      if (delta) {
        onNormalized({
          type: 'stream_event',
          event: {
            type: 'content_block_delta',
            index: stepIndex,
            delta: { type: 'text_delta', text: delta }
          }
        });
      }
      if (!NON_TOOL_STEPS.has(stepType)) {
        const id = `agy-step-${stepIndex}`;
        const name = normalizeAgyToolName(step);
        const input = asObj(step.tool_input ?? step.arguments ?? step.input);
        if (!activeTools.has(id)) {
          activeTools.add(id);
          onNormalized({
            type: 'assistant',
            message: {
              content: [{ type: 'tool_use', id, name, input }]
            }
          });
        }
        if (state === 'DONE' || state === 'ERROR' || state === 'FAILED') {
          onNormalized({
            type: 'user',
            message: {
              content: [
                {
                  type: 'tool_result',
                  tool_use_id: id,
                  is_error: state === 'ERROR' || state === 'FAILED' || step.is_error === true,
                  content: str(step.tool_output ?? step.output)
                }
              ]
            }
          });
        }
      }
      return;
    }
    if (kind === 'result') {
      const res = asObj(raw.result);
      const convId = str(res.conversation_id);
      if (convId) opts.onConversationId?.(convId);
      const status = str(res.status).toUpperCase();
      onNormalized({
        type: 'result',
        is_error: status === 'ERROR' || status === 'FAILED',
        result: str(res.response),
        structured_output: res.structured_output,
        usage: res.usage,
        num_turns: res.num_turns,
        duration_api_ms:
          typeof res.duration_seconds === 'number'
            ? Math.round(res.duration_seconds * 1000)
            : undefined
      });
    }
  };
}

/** Extracts final metadata (usage, turns, duration, status, conversation id) from agy stdout. */
export function agyResultMeta(stdout: string): {
  conversationId: string | null;
  status: string;
  response: string;
  structuredOutput: unknown;
  usage: Record<string, unknown> | undefined;
  numTurns: number | undefined;
  durationMs: number | undefined;
  hasResult: boolean;
} {
  const events = jsonEvents(stdout);
  let conversationId: string | null = null;
  let deltas = '';
  let finalResult: Record<string, unknown> | null = null;
  for (const e of events) {
    if (e.event === 'init') {
      const id = str(e.conversation_id) || str(asObj(e.init).conversation_id);
      if (id) conversationId = id;
    } else if (e.event === 'step_update') {
      const step = asObj(e.step_update);
      const id = str(step.conversation_id);
      if (id) conversationId = id;
      const piece = str(step.text_delta);
      if (piece) deltas += piece;
    } else if (e.event === 'result') {
      finalResult = asObj(e.result);
      const id = str(finalResult.conversation_id);
      if (id) conversationId = id;
    }
  }
  if (!finalResult) {
    return {
      conversationId,
      status: '',
      response: deltas,
      structuredOutput: undefined,
      usage: undefined,
      numTurns: undefined,
      durationMs: undefined,
      hasResult: false
    };
  }
  const usage =
    finalResult.usage && typeof finalResult.usage === 'object'
      ? (finalResult.usage as Record<string, unknown>)
      : undefined;
  return {
    conversationId,
    status: str(finalResult.status).toUpperCase(),
    response: str(finalResult.response) || deltas,
    structuredOutput: finalResult.structured_output,
    usage,
    numTurns: typeof finalResult.num_turns === 'number' ? finalResult.num_turns : undefined,
    durationMs:
      typeof finalResult.duration_seconds === 'number'
        ? Math.round(finalResult.duration_seconds * 1000)
        : undefined,
    hasResult: true
  };
}

/** Extracts tool calls made during an Antigravity stream-json run. */
export function agyToolsUsed(stdout: string): ToolUse[] | null {
  const events = jsonEvents(stdout);
  if (!events.some((e) => e.event === 'result' || e.event === 'init')) return null;
  const seen = new Map<number, { server: string; tool: string; done: boolean }>();
  for (const e of events) {
    if (e.event !== 'step_update') continue;
    const step = asObj(e.step_update);
    const stepType = str(step.step_type).toLowerCase();
    if (NON_TOOL_STEPS.has(stepType)) continue;
    const index = typeof step.step_index === 'number' ? step.step_index : seen.size;
    const fullName = normalizeAgyToolName(step);
    let server = 'builtin';
    let tool = fullName;
    if (fullName.startsWith('mcp__')) {
      const rest = fullName.slice('mcp__'.length);
      const cut = rest.indexOf('__');
      if (cut > 0) {
        server = rest.slice(0, cut);
        tool = rest.slice(cut + 2);
      }
    }
    const state = str(step.state).toUpperCase();
    const done = state === 'DONE' && step.is_error !== true;
    const prev = seen.get(index);
    seen.set(index, { server, tool, done: (prev?.done ?? false) || done });
  }
  const counts = new Map<string, ToolUse>();
  for (const item of seen.values()) {
    const key = JSON.stringify([item.server, item.tool]);
    const row = counts.get(key) ?? { server: item.server, tool: item.tool, n: 0, done: 0 };
    row.n++;
    if (item.done) row.done = (row.done ?? 0) + 1;
    counts.set(key, row);
  }
  return [...counts.values()];
}

/** Parses an Antigravity turn's final value (structured JSON or plain text). */
export function agyAnswer<T>(
  stdout: string,
  structured: boolean
): { ok: true; value: T } | { ok: false; why: 'failed' | 'unreadable' } {
  const meta = agyResultMeta(stdout);
  if (!meta.hasResult) return { ok: false, why: 'unreadable' };
  if (meta.status === 'ERROR' || meta.status === 'FAILED') return { ok: false, why: 'failed' };
  if (structured) {
    if (meta.structuredOutput !== undefined && meta.structuredOutput !== null)
      return { ok: true, value: meta.structuredOutput as T };
    const text = meta.response.trim();
    if (!text) return { ok: false, why: 'unreadable' };
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed === null) return { ok: false, why: 'unreadable' };
      return { ok: true, value: parsed as T };
    } catch {
      return { ok: false, why: 'unreadable' };
    }
  }
  return { ok: true, value: meta.response.trim() as T };
}
