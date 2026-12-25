import { statSync } from 'node:fs';
import type {
  Options,
  SpareProcess,
  Query,
  SDKUserMessage,
  McpServerConfig
} from '@anthropic-ai/claude-agent-sdk';
import { installedMac, accountDesktop } from '../homes.ts';
import type { AgentChoice } from '@uuli/contract';
import type { DriverHost } from './chat-driver.ts';
import { providerTemp, releaseProviderTemp } from './provider-temp.ts';
import type { CliRun, CliOut } from './run.ts';
import { CLAUDEAI_CONNECTORS_OFF, claudeSignIn } from '../agent-env.ts';
import { LIVE_SERVER_MS } from '../agent-tools.ts';
import { record } from '../diagnostics.ts';

type ToolCheck = NonNullable<Options['canUseTool']>;
export type ClaudeSelection = {
  chat: string;
  profile?: string;
  model?: string;
  effort?: Options['effort'];
  schema: string | null;
};
type Parked = {
  spare: SpareProcess;
  cwd: string;
  binary: string;
  check: NonNullable<DriverHost['verifyClaude']>;
  tool?: ToolCheck;
  windowsLoginCurrent?: () => boolean;
};
type Slot = {
  selection: ClaudeSelection;
  stop: AbortController;
  timer: ReturnType<typeof setTimeout>;
  parked?: Parked;
  checked?: Pick<Parked, 'binary' | 'check'>;
  child?: ReturnType<DriverHost['start']>;
  release?: () => void;
};
let idle: Slot | undefined;

export function matchesClaude(a: ClaudeSelection, b: ClaudeSelection) {
  return (
    a.chat === b.chat &&
    a.profile === b.profile &&
    a.model === b.model &&
    a.effort === b.effort &&
    a.schema === b.schema
  );
}
function fingerprint(path: string) {
  const info = statSync(path);
  return [path, info.dev, info.ino, info.size, info.mtimeMs].join(':');
}

export const claudeGuard: Options['hooks'] = {
  PreToolUse: [
    {
      matcher: '^mcp__',
      hooks: [
        async () => ({
          hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask' }
        })
      ]
    }
  ]
};

function discard(slot: Slot) {
  if (idle === slot) idle = undefined;
  clearTimeout(slot.timer);
  slot.stop.abort();
}

// The requested turn must match the executable and the verified SDK account.
export function preparedClaude(selection: ClaudeSelection, executable: string) {
  const slot = idle;
  if (!slot || !matchesClaude(slot.selection, selection)) return;
  const checked = slot.checked ?? slot.parked;
  if (!checked) return;
  if (slot.checked) discard(slot);
  try {
    if (fingerprint(executable) === checked.binary) return checked.check;
  } catch {
    // A removed or replaced CLI cannot inherit the previous sign-in check.
  }
  discard(slot);
  return;
}

// One empty sandbox for the active composer. The server never receives keystrokes.
export function warmClaude(
  agent: AgentChoice,
  selection: ClaudeSelection,
  runCli: (run: CliRun) => Promise<CliOut>
) {
  if (
    (process.platform === 'darwin'
      ? !installedMac() && (process.env.VITE_UULI_DESKTOP_DEV !== 'daily' || import.meta.env?.PROD)
      : !accountDesktop()) ||
    agent.cli !== 'claude' ||
    agent.profileDir !== selection.profile ||
    claudeSignIn(agent) ||
    !selection.schema
  )
    return;
  if (idle && matchesClaude(idle.selection, selection)) return;
  if (idle) discard(idle);
  const cwd = providerTemp();
  const stop = new AbortController();
  const slot: Slot = { selection, stop, timer: setTimeout(() => discard(slot), 20_000) };
  slot.timer.unref();
  idle = slot;
  const started = performance.now();
  void runCli({
    cli: 'claude',
    agent,
    args: ['-p'],
    cwd,
    input: '',
    // The slot expires after 20 seconds. Once claimed, the real turn owns all idle and stop checks.
    prewarm: true,
    ms: 24 * 60 * 60_000,
    signal: stop.signal,
    env: {
      ...CLAUDEAI_CONNECTORS_OFF,
      ENABLE_TOOL_SEARCH: 'true',
      CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: String(LIVE_SERVER_MS)
    },
    driver: async ({
      start,
      signal,
      executable,
      env,
      verifyClaude,
      prepareClaudeAccountOnly,
      windowsLoginCurrent
    }) => {
      if (!verifyClaude || signal.aborted) return false;
      const binary = fingerprint(executable);
      const { prewarm } = await import('@anthropic-ai/claude-agent-sdk');
      if (signal.aborted || idle !== slot) return false;
      if (prepareClaudeAccountOnly) {
        slot.checked = { binary, check: verifyClaude };
        record('claude.warm', { phase: 'ready', ms: Math.round(performance.now() - started) });
        return true;
      }
      const abortController = new AbortController();
      const cancel = () => abortController.abort();
      signal.addEventListener('abort', cancel, { once: true });
      let spare: SpareProcess | undefined;
      try {
        spare = await prewarm({
          initializeTimeoutMs: windowsLoginCurrent ? 10000 : 4000,
          options: {
            cwd,
            env,
            abortController,
            model: selection.model,
            effort: selection.effort,
            pathToClaudeCodeExecutable: executable,
            spawnClaudeCodeProcess: ({ args }) => (slot.child = start(args)),
            persistSession: false,
            settingSources: [],
            strictMcpConfig: true,
            tools: ['AskUserQuestion', 'ToolSearch'],
            permissionMode: 'default',
            allowedTools: [],
            includePartialMessages: true,
            hooks: claudeGuard,
            systemPrompt: 'Follow the instructions appended for this turn.',
            outputFormat: { type: 'json_schema', schema: JSON.parse(selection.schema!) },
            canUseTool: (...args) =>
              slot.parked?.tool?.(...args) ??
              Promise.resolve({ behavior: 'deny' as const, message: 'No active request.' })
          }
        });
        if (signal.aborted || idle !== slot) return false;
        slot.parked = { spare, cwd, binary, check: verifyClaude, windowsLoginCurrent };
        record('claude.warm', { phase: 'ready', ms: Math.round(performance.now() - started) });
        await new Promise<void>((resolve) => {
          slot.release = resolve;
          signal.addEventListener('abort', () => resolve(), { once: true });
        });
        return true;
      } finally {
        signal.removeEventListener('abort', cancel);
        abortController.abort();
        spare?.close();
      }
    }
  })
    .catch(() => {})
    .finally(() => {
      releaseProviderTemp(cwd);
      // Account-only preparation retains just a bounded check, no process or scratch files.
      if (slot.checked) return;
      if (idle === slot)
        record('claude.warm', { phase: 'failed', ms: Math.round(performance.now() - started) });
      discard(slot);
    });
}

// Never replay a prompt. Only the handshake may fall back to a cold launch.
export async function claimClaude(
  selection: ClaudeSelection,
  host: DriverHost,
  system: string,
  tool: ToolCheck,
  servers: Record<string, McpServerConfig> | undefined
) {
  const slot = idle;
  if (!slot || slot.selection.chat !== selection.chat) return;
  idle = undefined;
  const parked = slot.parked;
  if (
    !parked ||
    !host.verifyClaude ||
    host.signal.aborted ||
    !matchesClaude(slot.selection, selection)
  ) {
    discard(slot);
    return;
  }
  clearTimeout(slot.timer);
  slot.timer = setTimeout(() => discard(slot), parked.windowsLoginCurrent ? 3500 : 1500);
  const started = performance.now();
  const gate = Promise.withResolvers<AsyncGenerator<SDKUserMessage> | undefined>();
  async function* messages() {
    const source = await gate.promise;
    if (source) yield* source;
  }
  let stream: Query | undefined;
  const close = () => {
    host.signal.removeEventListener('abort', close);
    gate.resolve(undefined);
    if (parked.tool && slot.release) {
      parked.tool = undefined;
      slot.release();
    } else discard(slot);
  };
  host.signal.addEventListener('abort', close, { once: true });
  try {
    if (fingerprint(host.executable) !== parked.binary || parked.windowsLoginCurrent?.() === false)
      throw Error();
    // Check the still-pinned account while Claude prepares the session.
    const verified = parked.windowsLoginCurrent
      ? parked.check(undefined, AbortSignal.any([host.signal, slot.stop.signal])).catch(() => false)
      : undefined;
    stream = parked.spare.claim({
      prompt: messages(),
      options: { cwd: parked.cwd, appendSystemPrompt: system }
    });
    await parked.spare.claimed;
    const { email, apiProvider, subscriptionType } = await stream.accountInfo();
    // The Windows spare can read its own login but not the account metadata
    // in the user's settings. Ask the installed CLI to recheck that identity.
    if (parked.windowsLoginCurrent) {
      if (
        host.verifyClaude !== parked.check ||
        apiProvider !== 'firstParty' ||
        !subscriptionType ||
        !parked.windowsLoginCurrent() ||
        (email && !(await parked.check(email, host.signal))) ||
        !(await verified)
      )
        throw Error();
    } else if (
      !email ||
      !(await parked.check(email, host.signal)) ||
      !(await host.verifyClaude(email, host.signal))
    )
      throw Error();
    if (servers) {
      if (Object.keys(servers).length !== 1 || servers['uuli-local']?.type !== 'http')
        throw Error();
      const config = parked.windowsLoginCurrent
        ? {
            'uuli-local': await (
              await import('./claude-windows.ts')
            ).windowsLiveServer(servers['uuli-local'], host.signal)
          }
        : servers;
      const result = await stream.setMcpServers(config);
      if (Object.keys(result.errors).length || !result.added.includes('uuli-local')) throw Error();
    }
    if (host.signal.aborted || slot.stop.signal.aborted || parked.windowsLoginCurrent?.() === false)
      throw Error();
    clearTimeout(slot.timer);
    parked.tool = tool;
    record('claude.warm', { phase: 'claimed', ms: Math.round(performance.now() - started) });
    return {
      stream,
      child: slot.child,
      send: gate.resolve,
      close,
      detach: () => host.signal.removeEventListener('abort', close)
    };
  } catch {
    close();
    stream?.close();
    record('claude.warm', { phase: 'fallback', ms: Math.round(performance.now() - started) });
  }
}
