// What a blind run's copy keeps for a developer's look, beside Claude Code's own logs in its
// `ai-debug/` folder: every tool call with its verdict, every note Uuli shows or holds back beside
// an answer, and every sort exchange. Written only by a copy of an invented person
// (`UULI_AI_DEBUG_DIR` and `UULI_SCAN_HOME` set, a live scratch copy), never by the app: there the
// words stay in the ledger as counts only. A line that cannot be written is skipped; nothing it
// logs is ever touched.
// docs/decisions/2026-12-08_a-blind-run-keeps-each-exchange-at-a-waking-hour.md
import { AsyncLocalStorage } from 'node:async_hooks';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ConsentVerdict } from '@uuli/contract';
import { isLiveScratchCopy } from '../homes.ts';

/** The folder a debug-on copy writes to, or null: then nothing here writes anything. */
export function debugDir(env: NodeJS.ProcessEnv = process.env): string | null {
  const dir = env.UULI_AI_DEBUG_DIR;
  if (!dir || !env.UULI_SCAN_HOME || !isLiveScratchCopy(env)) return null;
  return dir;
}

/** The files this module appends to, one JSON line each. */
export const DEBUG_FILES = {
  tools: 'tools.jsonl',
  asides: 'asides.jsonl',
  sorts: 'sorts.jsonl'
} as const;

/** Appends one JSON line to `file` in the debug folder, readable by this user alone. */
export function appendDebug(file: keyof typeof DEBUG_FILES, record: object): void {
  const dir = debugDir();
  if (!dir) return;
  try {
    mkdirSync(dir, { recursive: true });
    appendFileSync(
      join(dir, DEBUG_FILES[file]),
      JSON.stringify({ at: new Date().toISOString(), pid: process.pid, ...record }) + '\n',
      { mode: 0o600 }
    );
  } catch {
    // A debug line is for a developer's look: the work goes on without it.
  }
}

// ---------------------------------------------------------------------------------------------
// Tool calls

/** How a tool call ended, as the turn's own records show it. */
export type ToolOutcome = 'read' | 'changed' | 'waiting' | 'refused' | 'failed';

/** One tool call: what the AI passed, and what happened. */
export interface ToolLog {
  /** The MCP server: `uuli-local` (a chat's tools) or `uuli` (the connected AI's). */
  server: string;
  chat: string | null;
  tool: string;
  args: unknown;
  outcome: ToolOutcome;
  /**
   * The consent gate's verdict when one was given this call (`heardVerdict`), else the verdict
   * the outcome shows: act for a change made, offer for one waiting, refuse for none.
   */
  verdict: ConsentVerdict | { act: 'act' | 'offer' | 'refuse'; reason: string } | null;
  /** The tool's own answer, cut, so a refusal's reason can be read. */
  text: string;
  isError: boolean;
  ms: number;
}

/** How much of a tool's answer a log line keeps. */
export const TOOL_TEXT_MAX = 1_200;

// Parallel calls on one turn each own their consent verdict.
const callState = new AsyncLocalStorage<{ verdict?: ConsentVerdict; signal?: AbortSignal }>();
// Callbacks such as computer and preview approvals may capture a turn-wide signal
// before the individual MCP request arrives. Keep cancellation local to this call.
export function toolSignal(signal: AbortSignal): AbortSignal;
export function toolSignal(signal?: AbortSignal): AbortSignal | undefined;
export function toolSignal(signal?: AbortSignal) {
  const active = callState.getStore()?.signal;
  return active && signal && active !== signal
    ? AbortSignal.any([signal, active])
    : (active ?? signal);
}

export function heardVerdict(verdict: ConsentVerdict): void {
  const state = callState.getStore();
  if (state) state.verdict = verdict;
}

export const callVerdict = (): ConsentVerdict | null => callState.getStore()?.verdict ?? null;

export function logToolCall(entry: ToolLog): void {
  appendDebug('tools', entry);
}

/** The text of an MCP tool result, joined. */
export function resultText(result: unknown): { text: string; isError: boolean } {
  const r = result as { content?: { type?: string; text?: string }[]; isError?: boolean } | null;
  const text = (r?.content ?? [])
    .map((c) => (typeof c.text === 'string' ? c.text : ''))
    .join('\n')
    .slice(0, TOOL_TEXT_MAX);
  return { text, isError: !!r?.isError };
}

/** The part of an MCP server this module wraps: its tool registration. */
interface Registers {
  registerTool: (...args: never[]) => unknown;
}

/**
 * Wraps every tool `server` registers from now on, so each call is heard: `before` runs first and
 * gives what `after` needs to tell what the call did. The call's result is returned untouched.
 */
export function hearCalls<S>(
  server: Registers,
  heard: (tool: string) => {
    before: () => S;
    after: (got: { args: unknown; result: unknown; ms: number; threw: boolean }, was: S) => void;
  },
  enabled = !!debugDir(),
  request?: AbortSignal
): void {
  if (!enabled && !request) return;
  const register = server.registerTool.bind(server) as (...a: unknown[]) => unknown;
  (server as { registerTool: (...a: unknown[]) => unknown }).registerTool = (...a: unknown[]) => {
    const name = String(a[0]);
    const cb = a[a.length - 1];
    if (typeof cb !== 'function') return register(...a);
    const hooks = heard(name);
    const wrapped = (...callArgs: unknown[]) =>
      callState.run(
        { signal: request ? requestSignal(request, callArgs.at(-1)) : undefined },
        async () => {
          if (!enabled) return cb(...callArgs);
          const was = hooks.before();
          const start = performance.now();
          try {
            const result = await (cb as (...x: unknown[]) => Promise<unknown>)(...callArgs);
            hooks.after(
              {
                args: callArgs[0],
                result,
                ms: Math.round(performance.now() - start),
                threw: false
              },
              was
            );
            return result;
          } catch (e) {
            hooks.after(
              {
                args: callArgs[0],
                result: {
                  content: debugDir() ? [{ type: 'text', text: String(e) }] : [],
                  isError: true
                },
                ms: Math.round(performance.now() - start),
                threw: true
              },
              was
            );
            throw e;
          }
        }
      );
    return register(...a.slice(0, -1), wrapped);
  };
}

/**
 * The connected AI's tools (`mcp.ts`), logged with no turn: a read, or a change shown by its own
 * answer. One call after the server is made: `logConnectedTools(server)`.
 */
export function logConnectedTools(server: Registers): void {
  hearCalls<null>(server, (tool) => ({
    before: () => null,
    after: ({ args, result, ms, threw }) => {
      const { text, isError } = resultText(result);
      logToolCall({
        server: 'uuli',
        chat: null,
        tool,
        args,
        outcome: threw ? 'failed' : isError ? 'refused' : 'read',
        verdict: null,
        text,
        isError,
        ms
      });
    }
  }));
}

// ---------------------------------------------------------------------------------------------
// Notes beside an answer

/** One note Uuli could put beside an answer. */
export interface AsideNote {
  text: string;
  sentence?: string;
}

/**
 * Every note an answer could show: the ones shown, and the ones held back with why ("one note at
 * most", "a draft", "no id"), so precision can be counted without showing people.
 */
export function logAsides(entry: {
  chat: string | null;
  /** The user's line the answer is for. */
  line: string | null;
  shown: AsideNote[];
  held: (AsideNote & { why: string })[];
}): void {
  if (!entry.shown.length && !entry.held.length) return;
  appendDebug('asides', entry);
}

// ---------------------------------------------------------------------------------------------
// Sort exchanges

/** Which list sort an AI call is, from where it was asked: the Add box or the watcher. */
export type SortKind = 'sort-box' | 'sort-watch';

/**
 * The sort a call is, read from the calling code's place in the stack: the Add box asks through
 * `watch/path.ts` under the Change exit, the watcher through `processors/commitments.ts` under
 * `sort`. Null for any other call. Read only with the debug folder on.
 */
export function sortKindOf(purpose: string, stack: string | undefined): SortKind | null {
  if (purpose === 'sort') return 'sort-watch';
  if (purpose === 'change' && stack && /[/\\]watch[/\\]path\.ts/.test(stack)) return 'sort-box';
  return null;
}

export function logSort(entry: {
  kind: SortKind;
  model: string | null;
  system: string;
  prompt: string;
  answer: unknown;
  why: string | null;
  ms: number;
}): void {
  appendDebug('sorts', entry);
}

function requestSignal(request: AbortSignal, extra: unknown) {
  const signal = (extra as { signal?: unknown } | undefined)?.signal;
  return signal instanceof AbortSignal ? AbortSignal.any([request, signal]) : request;
}
