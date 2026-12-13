// The one place Uuli starts the user's AI app (`claude` or `codex`). Every call to it, and every
// read of what the installed app can do, comes through `runCli`, so a test can stand in for the
// process with `useCliRunner` and no test can start a real one.
import type { AgentChoice, AgentCli } from '@uuli/contract';
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { findTool, isSandboxed, pathList, spawnTool } from '@uuli/platform';
import { callEnv } from '../agent-env.ts';

export interface CliRun {
  cli: AgentCli;
  agent: AgentChoice;
  /** Any account on the Mac can read argv, so nothing secret goes here (MCP settings go by path). */
  args: string[];
  /** Written to the process's stdin. */
  input: string;
  cwd: string;
  /** How long the process may run before it is stopped. */
  ms: number;
  /** Each non-empty stdout line, as it arrives. */
  onLine?: (line: string) => void;
  /** Stops the process when it fires: the user sent more before the answer came (a chat). */
  signal?: AbortSignal;
  /** Added to the process's environment. */
  env?: Record<string, string>;
}

export interface CliOut {
  code: number | null;
  stdout: string;
  stderr: string;
  /** True when the process was stopped for running past `ms`. */
  timedOut: boolean;
}

export type CliRunner = (run: CliRun) => Promise<CliOut>;

/** A call in a sandbox (`isSandboxed`) with no stand-in runner: a test forgot `useCliRunner`. */
export class NoAiInSandbox extends Error {
  constructor() {
    super('No AI in a sandbox: call useCliRunner first');
    this.name = 'NoAiInSandbox';
  }
}

/** What a watcher sees of a run: read-only, so watching can never change what is sent. */
export type WatchedRun = Readonly<{ cli: AgentCli; args: readonly string[]; input: string }>;

let standIn: CliRunner | null = null;
let watcher: ((run: WatchedRun) => void) | null = null;

/** For tests: answer every run with `runner` instead of a process. `null` takes it away. */
export function useCliRunner(runner: CliRunner | null): void {
  standIn = runner;
}

/** For the judged eval's --keep-answers: `watch` sees every run's arguments and input. */
export function watchCliRuns(watch: ((run: WatchedRun) => void) | null): void {
  watcher = watch;
}

/**
 * Runs the user's AI app once, without the login's own instructions or memory (`callEnv`).
 * Rejects when it cannot start. In a sandbox with no stand-in it rejects before anything starts
 * (no login shell either), so a test never spends the user's login.
 */
export async function runCli(run: CliRun): Promise<CliOut> {
  // Stopped before it started: nothing runs.
  if (run.signal?.aborted) return { code: null, stdout: '', stderr: 'stopped', timedOut: false };
  watcher?.(run);
  if (standIn) return standIn(run);
  if (isSandboxed()) throw new NoAiInSandbox();
  return spawnCli(run, { ...callEnv(run.agent, await pathList()), ...run.env });
}

/** How long a stopped process gets to end before it is ended outright, and then how long its pipes get to close. */
export const STOP_GRACE_MS = 5_000;

// Keep sign-in and runtime files available while protecting stored conversations,
// personal memory and persistent startup instructions from provider subprocesses.
const history = [
  'sessions',
  'archived_sessions',
  'history.jsonl',
  'projects',
  'memories',
  'shell_snapshots'
];
const protectedFiles = [
  'config.toml',
  'settings.json',
  'hooks',
  'hooks.json',
  'rules',
  'skills',
  'plugins',
  'AGENTS.md',
  'CLAUDE.md'
];
function profileRestrictions(profile: string) {
  const files = [...history, ...protectedFiles];
  return {
    args: files.flatMap((file, i) => ['-D', 'SENSITIVE' + i + '=' + join(profile, file)]),
    policy: files.map(
      (_, i) =>
        '(deny ' +
        (i < history.length ? 'file-read* ' : '') +
        'file-write* (subpath (param "SENSITIVE' +
        i +
        '")))'
    )
  };
}

/** The outer Mac sandbox follows child processes, including a command the CLI starts. */
export function codexBox(home: string, profile: string, folder: string) {
  const restrictions = profileRestrictions(profile);
  const policy = [
    '(version 1)',
    '(allow default)',
    '(deny file-read* file-write* (subpath (param "HOME")) (subpath "/Users") (subpath "/Volumes"))',
    // Node resolves the CLI symlink one ancestor at a time. It needs to stat /Users itself.
    '(allow file-read-metadata (literal "/Users") (subpath (param "HOME")))',
    '(allow file-read* (subpath (param "NODE")) (subpath (param "BIN")) (subpath (param "TOOLS")) (subpath (param "PROFILE")))',
    '(allow file-write* (subpath (param "PROFILE")))',
    ...restrictions.policy,
    '(deny file-read* file-write* (regex #"/uuli-ai-[^/]+(/|$)"))',
    '(allow file-read* file-write* (subpath (param "CALL")))'
  ].join('\n');
  return [
    '-D',
    'HOME=' + home,
    '-D',
    'PROFILE=' + profile,
    ...restrictions.args,
    '-D',
    'NODE=' + join(home, '.nvm/versions/node'),
    '-D',
    'BIN=' + join(home, '.local/bin'),
    '-D',
    'TOOLS=' + join(home, '.local/share/codex'),
    '-D',
    'CALL=' + folder,
    '-p',
    policy
  ];
}

/** Claude's native install and Keychain sign-in need their own runtime paths.
 * Keep private Mac stores and other providers out of a normal prompt process. */
export function claudeBox(home: string, profile: string, folder: string) {
  const restrictions = profileRestrictions(profile);
  const blocked = [
    '.ssh',
    '.aws',
    '.codex',
    '.grok',
    'Library/Messages',
    'Library/Mail',
    'Library/Calendars',
    'Library/Application Support/Uuli',
    'Pictures/Photos Library.photoslibrary'
  ];
  return [
    ...restrictions.args,
    ...blocked.flatMap((file, i) => ['-D', 'BLOCK' + i + '=' + join(home, file)]),
    '-D',
    'CALL=' + folder,
    '-p',
    [
      '(version 1)',
      '(allow default)',
      ...blocked.map((_, i) => '(deny file-read* file-write* (subpath (param "BLOCK' + i + '")))'),
      ...restrictions.policy,
      '(deny file-read* file-write* (regex #"/uuli-ai-[^/]+(/|$)"))',
      '(allow file-read* file-write* (subpath (param "CALL")))'
    ].join('\n')
  ];
}

function spawnCli(run: CliRun, env: NodeJS.ProcessEnv): Promise<CliOut> {
  return new Promise((resolve, reject) => {
    // Through the platform, which finds a Windows `.cmd` shim on PATH; elsewhere a plain spawn.
    let file: string = run.cli;
    let args = run.args;
    if (process.platform === 'darwin' && run.cli === 'codex' && args[0] === 'exec') {
      const home = realpathSync(homedir());
      const profile = realpathSync(env.CODEX_HOME ?? join(home, '.codex'));
      if (!profile.startsWith(home + '/') || !/^\.codex[^/]*$/.test(profile.slice(home.length + 1)))
        throw new Error('Codex needs a private profile.');
      const tool = findTool('codex', (env.PATH ?? '').split(':'));
      if (!tool) throw new Error('Codex is not installed.');
      file = '/usr/bin/sandbox-exec';
      args = [...codexBox(home, profile, realpathSync(run.cwd)), tool.file, ...args];
    }
    if (
      process.platform === 'darwin' &&
      run.cli === 'claude' &&
      args[0] === '-p' &&
      args.includes('--strict-mcp-config')
    ) {
      const home = realpathSync(homedir());
      const profile = realpathSync(env.CLAUDE_CONFIG_DIR ?? join(home, '.claude'));
      const tool = findTool('claude', (env.PATH ?? '').split(':'));
      if (!tool) throw new Error('Claude is not installed.');
      file = '/usr/bin/sandbox-exec';
      args = [...claudeBox(home, profile, realpathSync(run.cwd)), tool.file, ...args];
    }
    const child = spawnTool(file, args, {
      cwd: run.cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    let pending = '';
    let timedOut = false;
    let settled = false;
    const later: NodeJS.Timeout[] = [];
    // A process can outlive a stop request, and a process it started can hold its pipes open after
    // it ends, so a stop is followed by an outright end and then by a give-up: a call never hangs.
    const stop = () => {
      if (later.length) return;
      child.kill('SIGTERM');
      later.push(
        setTimeout(() => child.exitCode === null && child.kill('SIGKILL'), STOP_GRACE_MS),
        setTimeout(() => finish(null), 2 * STOP_GRACE_MS)
      );
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, run.ms);
    run.signal?.addEventListener('abort', stop, { once: true });
    const line = (text: string) => {
      if (run.onLine && text.trim()) run.onLine(text);
    };
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const t of later) clearTimeout(t);
      run.signal?.removeEventListener('abort', stop);
      child.stdout?.destroy();
      child.stderr?.destroy();
      line(pending);
      resolve({ code, stdout, stderr, timedOut });
    };
    child.stdout?.on('data', (d: Buffer) => {
      const text = d.toString();
      stdout += text;
      if (!run.onLine) return;
      pending += text;
      let i;
      while ((i = pending.indexOf('\n')) >= 0) {
        line(pending.slice(0, i));
        pending = pending.slice(i + 1);
      }
    });
    child.stderr?.on('data', (d: Buffer) => (stderr += d.toString()));
    // A process that exits before reading all its input makes stdin fail with EPIPE. Its exit
    // code already says how it ended; left unhandled, the error would stop the whole server.
    child.stdin?.on('error', () => {});
    child.on('error', (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const t of later) clearTimeout(t);
      run.signal?.removeEventListener('abort', stop);
      reject(e);
    });
    child.on('close', (code) => finish(code));
    child.stdin?.end(run.input);
  });
}
