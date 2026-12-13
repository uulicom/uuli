// The one place Uuli starts the user's AI app (`claude` or `codex`). Every call to it, and every
// read of what the installed app can do, comes through `runCli`, so a test can stand in for the
// process with `useCliRunner` and no test can start a real one.
import type { AgentChoice, AgentCli } from '@uuli/contract';
import {
  realpathSync,
  mkdirSync,
  readFileSync,
  lstatSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { findTool, isSandboxed, pathList, spawnTool } from '@uuli/platform';
import { parse, stringify, type TomlTable } from 'smol-toml';
import { callEnv, ownProfileDir } from '../agent-env.ts';

export interface CliRun {
  cli: AgentCli;
  agent: AgentChoice;
  /** Any account on the Mac can read argv, so nothing secret goes here (MCP settings go by path). */
  args: string[];
  /** Rebuild overrides for the settings Codex will actually load in a disposable home. */
  argsForCodexHome?: (profileDir: string) => string[];
  /** Written to the process's stdin. */
  input: string;
  ownSetup?: boolean;
  images?: string[];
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
  // Grok installs its own Mac sandbox. A second sandbox makes macOS reject the first.
  if (run.cli === 'grok' && run.args[0] === '--prompt-file') {
    const sandbox = run.args.indexOf('--sandbox');
    if (
      sandbox < 0 ||
      run.args[sandbox + 1] !== 'uuli' ||
      run.env?.HOME !== run.cwd ||
      run.env?.GROK_HOME !== join(run.cwd, '.grok')
    )
      throw new Error('Grok requires an isolated prompt.');
  }
  watcher?.(run);
  if (standIn) return standIn(run);
  if (isSandboxed()) throw new NoAiInSandbox();
  const path = await pathList();
  if (run.signal?.aborted) return { code: null, stdout: '', stderr: 'stopped', timedOut: false };
  return spawnCli(run, { ...callEnv(run.agent, path), ...run.env });
}

/** How long a stopped process gets to end before it is ended outright, and then how long its pipes get to close. */
export const STOP_GRACE_MS = 5_000;

// Each prompt gets its own HOME, caches and temp files. Never copy a credential.
// Path-bound keyrings keep their original profile identity under the same file restrictions.
export function turnHome(
  cli: Exclude<AgentCli, 'grok'>,
  home: string,
  profile: string,
  folder: string,
  env: NodeJS.ProcessEnv,
  setup = false
) {
  env.TMPDIR = folder;
  env.HOME = folder;
  env.XDG_CACHE_HOME = join(folder, '.cache');
  if (cli === 'claude') {
    // Claude otherwise opens /tmp/claude-<uid> even with TMPDIR set.
    // Keep its scratch files in this turn, including with a bound sign-in.
    env.CLAUDE_CODE_TMPDIR = folder;
    if (setup) env.HOME = home;
    if (setup || env.CLAUDE_CONFIG_DIR) return;
    // The default login must leave CLAUDE_CONFIG_DIR unset for Keychain.
    mkdirSync(join(folder, '.claude'), { mode: 0o700 });
    let account;
    try {
      const config = JSON.parse(readFileSync(join(home, '.claude.json'), 'utf8'));
      account = config?.oauthAccount;
    } catch {
      return;
    }
    if (account)
      writeFileSync(
        join(folder, '.claude.json'),
        JSON.stringify({ oauthAccount: account, hasCompletedOnboarding: true }),
        { mode: 0o600, flag: 'wx' }
      );
    return;
  }
  // Codex refuses to create helpers inside TMPDIR. Keep its temp area beside its profile.
  env.TMPDIR = join(folder, 'tmp');
  mkdirSync(env.TMPDIR, { mode: 0o700, recursive: true });
  env.CODEX_SQLITE_HOME = folder;
  let config: TomlTable = {};
  try {
    config = parse(readFileSync(join(profile, 'config.toml'), 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (
    setup ||
    (config.cli_auth_credentials_store && config.cli_auth_credentials_store !== 'file')
  ) {
    env.CODEX_HOME = profile;
    return;
  }
  const dir = join(folder, '.codex');
  mkdirSync(dir, { mode: 0o700 });
  env.CODEX_HOME = dir;
  const auth = join(profile, 'auth.json');
  const info = lstatSync(auth, { throwIfNoEntry: false });
  if (info) {
    if (!info.isFile()) throw new Error('Expected a regular sign-in file.');
    symlinkSync(auth, join(dir, 'auth.json'));
  }
  const keys = [
    'model',
    'model_provider',
    'model_providers',
    'model_reasoning_effort',
    'service_tier',
    'forced_login_method',
    'forced_chatgpt_workspace_id',
    'chatgpt_base_url',
    'openai_base_url'
  ];
  const kept = Object.fromEntries(Object.entries(config).filter(([key]) => keys.includes(key)));
  writeFileSync(join(dir, 'config.toml'), stringify(kept), { mode: 0o600, flag: 'wx' });
}

// Restrict the whole process tree, including Claude calls with approved external tools.
export function providerBox(
  cli: Exclude<AgentCli, 'grok'>,
  home: string,
  profile: string,
  folder: string,
  setup = false,
  images: string[] = [],
  bound = false
) {
  const args: string[] = [];
  const rules = [
    '(version 1)',
    '(allow default)',
    '(deny file-read* file-write* (subpath "/Users") (subpath "/Volumes") (subpath "/private/tmp") (subpath "/private/var/folders") (subpath (param "HOME")))',
    '(allow file-read-metadata (literal "/Users") (subpath (param "HOME")) (subpath "/private/var/folders") (subpath "/private/tmp"))'
  ];
  const allow = (path: string, type = 'literal', op = 'file-read*') => {
    const key = 'PATH' + args.length;
    args.push('-D', key + '=' + path);
    rules.push('(allow ' + op + ' (' + type + ' (param "' + key + '")))');
  };
  for (const bin of ['.nvm/versions/node', '.local/bin', '.local/share/' + cli, '.' + cli + '/bin'])
    allow(join(home, bin), 'subpath');
  if (cli === 'codex') {
    allow(join(profile, 'auth.json'), 'literal', 'file-read* file-write*');
    // Codex rotates its own login with an atomic rename in the same directory.
    rules.push(
      '(allow file-read* file-write* (require-all (subpath (param "PROFILE")) (regex #"/[.]auth-[a-zA-Z0-9]+$")))'
    );
    if (setup || bound) allow(join(profile, 'config.toml'));
  } else if (cli === 'claude') {
    if (bound) allow(join(profile, '.claude.json'));
    if (setup) {
      allow(join(home, '.claude.json'));
      allow(join(profile, 'settings.json'));
    }
  }
  if (setup) for (const dir of ['plugins', 'hooks', 'skills']) allow(join(profile, dir), 'subpath');
  for (const image of images) allow(image);
  rules.push('(deny file-read* file-write* (regex #"/uuli-ai-[^/]+(/|$)"))');
  allow(folder, 'subpath', 'file-read* file-write*');
  return ['-D', 'HOME=' + home, '-D', 'PROFILE=' + profile, ...args, '-p', rules.join('\n')];
}

function spawnCli(run: CliRun, env: NodeJS.ProcessEnv): Promise<CliOut> {
  return new Promise((resolve, reject) => {
    let file: string = run.cli;
    let args = run.args;
    if (
      process.platform === 'darwin' &&
      run.cli !== 'grok' &&
      args[0] === (run.cli === 'claude' ? '-p' : 'exec')
    ) {
      const home = realpathSync(homedir());
      const profile = realpathSync(run.agent.profileDir ?? join(home, '.' + run.cli));
      if (!ownProfileDir(profile, home) || profile === home)
        throw new Error('Invalid provider profile.');
      const folder = realpathSync(run.cwd);
      const tool = findTool(run.cli, (env.PATH ?? '').split(':'));
      if (!tool) throw new Error('AI app is not installed.');
      const setup = run.ownSetup === true;
      turnHome(run.cli, home, profile, folder, env, setup);
      // A bare enabled=false for a server absent from this config fails Codex's
      // transport validation. Keep disabling system and managed servers by name.
      if (
        run.cli === 'codex' &&
        env.CODEX_HOME &&
        env.CODEX_HOME !== profile &&
        run.argsForCodexHome
      )
        args = run.argsForCodexHome(env.CODEX_HOME);
      file = '/usr/bin/sandbox-exec';
      args = [
        ...providerBox(
          run.cli,
          home,
          profile,
          folder,
          setup,
          run.images?.map((p) => realpathSync(p)),
          env.CODEX_HOME === profile || !!env.CLAUDE_CONFIG_DIR
        ),
        tool.file,
        ...args
      ];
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
