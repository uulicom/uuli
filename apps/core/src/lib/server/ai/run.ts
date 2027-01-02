import { acpLaunch } from './acp/launch.ts';
import type { AcpLaunch } from './acp/registry.ts';
import { powerClock } from '../live/power.ts';
import { activeDeadline } from '../decision-time.ts';
import { createInterface } from 'node:readline';
import { DriverSummary } from './driver-summary.ts';
// The one place Uuli starts the user's AI app. Every call to it, and every
// read of what the installed app can do, comes through `runCli`, so a test can stand in for the
// process with `useCliRunner` and no test can start a real one.
import { isCloudProvider } from '../gate/provider.ts';
import type { ChatDriver, DriverHost } from './chat-driver.ts';
import type { TurnTime } from './turn-time.ts';
import type { AgentChoice, AgentCli } from '@uuli/contract';
import {
  constants,
  realpathSync,
  mkdirSync,
  readFileSync,
  lstatSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { codexImages } from './codex-images.ts';
import { mkdtemp, open, realpath, stat } from 'node:fs/promises';
import { providerTemp, releaseProviderTemp } from './provider-temp.ts';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { findTool, isSandboxed, pathList, spawnTool, run as runTool } from '@uuli/platform';
import { defaultProfileDir } from '@uuli/funnel';
import { history, record, span, framesOf } from '../diagnostics.ts';
import { parse, stringify, type TomlTable } from 'smol-toml';
import { nativeEnvironment } from '../developer-env.ts';
import { AGY_NATIVE_NOTICE, alternateAgyProfile, startAgyFront } from './agy-home.ts';
import { windowsClaude } from './claude-windows.ts';
import { linuxClaude } from './claude-linux.ts';
import { accountDesktop } from '../homes.ts';
import { callEnv, ownProfileDir } from '../agent-env.ts';
import { classifyStdoutJson } from './tools-used.ts';

// Only the fixed, prompt-free driver below can open the original profile for maintenance.
const maintenance = new WeakSet<CliRun>();

export async function deleteCodexRollout(agent: AgentChoice, threadId: string) {
  if (agent.cli !== 'codex') return;
  const cwd = await mkdtemp(join(tmpdir(), 'uuli-cleanup-'));
  const run: CliRun = {
    cli: 'codex',
    agent,
    cwd,
    input: '',
    ms: 4000,
    args: [
      'app-server',
      '--listen',
      'stdio://',
      '--disable',
      'hooks',
      '--disable',
      'plugins',
      '--disable',
      'apps'
    ],
    driver: async ({ start, signal }) => {
      const child = start();
      const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
      const frames = lines[Symbol.asyncIterator]();
      const send = (request: object) => child.stdin.write(JSON.stringify(request) + '\n');
      try {
        send({
          id: 0,
          method: 'initialize',
          params: {
            clientInfo: { name: 'uuli', version: '1.0.0' },
            capabilities: { experimentalApi: true }
          }
        });
        let next = 0;
        for await (const line of frames) {
          if (signal.aborted) return false;
          const frame = JSON.parse(line);
          if (frame.method || frame.id !== next) continue;
          if (frame.error || !frame.result) return false;
          if (next === 0) {
            send({ method: 'initialized' });
            send({ id: ++next, method: 'thread/read', params: { threadId, includeTurns: false } });
          } else if (next === 1) {
            const t = frame.result.thread;
            if (
              t?.id !== threadId ||
              t.threadSource !== 'uuli' ||
              !['uuli', 'uuli_dev'].includes(t.originator)
            )
              return false;
            send({ id: ++next, method: 'thread/delete', params: { threadId } });
          } else return true;
        }
        return false;
      } finally {
        lines.close();
        child.stdin.end();
      }
    }
  };
  maintenance.add(run);
  try {
    await runCli(run);
  } finally {
    releaseProviderTemp(cwd);
  }
}

export interface CliRun {
  acp?: AcpLaunch;
  acpBridge?: import('./acp/stdio-bridge.ts').AnyAcpBridge;
  prewarm?: boolean;
  warmSelection?: import('./claude-warm.ts').ClaudeSelection;
  native?: import('./native-work.ts').NativeWork;
  cli: AgentCli;
  agent: AgentChoice;
  /** Any account on the Mac can read argv, so nothing secret goes here (MCP settings go by path). */
  args: string[];
  /** Rebuild overrides for the settings Codex will actually load in a disposable home. */
  argsForCodexHome?: (profileDir: string) => string[];
  /** Written to the process's stdin. */
  input: string;
  streamInput?: (stdin: import('node:stream').Writable) => {
    line: (text: string) => void;
    close: () => void;
  };
  driver?: ChatDriver;
  /** Structured inputs to the driver, never added to process arguments or diagnostics. */
  chatInput?: {
    system: string;
    model?: string;
    effort?: string;
    schema: string | null;
    config?: string;
  };
  codexKeychain?: boolean;
  ownSetup?: boolean;
  images?: string[];
  cwd: string;
  /** Duration limit only for noninteractive calls. */
  ms: number;
  turnTime?: TurnTime;
  /** The scope of approvals delivered via a separate MCP request. */
  decisionScope?: string;
  /** Each non-empty stdout line, as it arrives. */
  onLine?: (line: string) => void;
  /** Stops the process on cancellation, a new question sent now or revoked access. */
  signal?: AbortSignal;
  /** Added to the process's environment. */
  env?: Record<string, string>;
}

export interface CliOut {
  code: number | null;
  stdout: string;
  stderr: string;
  /** True when a background time limit stopped the process. */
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
  if (!isCloudProvider(run.cli) || run.agent.cli !== run.cli)
    throw new Error('Invalid CLI provider');
  return span(async () => {
    const provider = run.cli;
    const operation = run.prewarm
      ? 'prewarm'
      : run.args[0] === '--version'
        ? 'version'
        : run.args[0] === 'auth' ||
            run.args[0] === 'models' ||
            (run.args[0] === 'mcp' && run.args[1] === 'login')
          ? 'auth'
          : run.args[0] === '--help' ||
              run.args[0] === 'features' ||
              (run.args[0] === 'acp' && run.args[1] === '--help')
            ? 'capabilities'
            : 'request';
    const start = performance.now();
    record('cli.started', {
      provider,
      operation,
      timeoutMs: run.turnTime ? 0 : run.ms,
      ...(run.turnTime?.idleLimitMs ? { idleLimitMs: run.turnTime.idleLimitMs } : {})
    });
    const elapsed = () => Math.round(performance.now() - start);
    try {
      const out = await execute(run);
      const reason = out.timedOut
        ? 'timeout'
        : run.signal?.aborted
          ? 'cancelled'
          : out.code === 0
            ? 'ok'
            : out.code === null
              ? 'signal'
              : 'exit';
      const stdoutBytes = Buffer.byteLength(out.stdout, 'utf8');
      const stdoutJson =
        operation === 'request' || operation === 'auth'
          ? classifyStdoutJson(out.stdout)
          : undefined;
      record(
        'cli.ended',
        {
          provider,
          operation,
          code: out.code,
          ms: elapsed(),
          reason,
          stdoutBytes,
          ...(stdoutJson ? { stdoutJson } : {}),
          ...run.turnTime?.metrics()
        },
        reason === 'ok' ? 'info' : reason === 'cancelled' ? 'warn' : 'error'
      );
      if (operation === 'version')
        record('cli.version', {
          provider,
          version: reason === 'ok' ? cliVersion(out.stdout) : null
        });
      return out;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      const reason =
        error instanceof NoAiInSandbox
          ? 'sandbox'
          : code === 'ENOENT'
            ? 'missing'
            : code === 'EACCES' || code === 'EPERM'
              ? 'permission'
              : 'startup';
      record(
        'cli.ended',
        { provider, operation, code: null, ms: elapsed(), reason },
        'error',
        framesOf(error)
      );
      throw error;
    }
  });
}

async function execute(run: CliRun): Promise<CliOut> {
  // Stopped before it started: nothing runs.
  if (run.signal?.aborted) return { code: null, stdout: '', stderr: 'stopped', timedOut: false };
  // Grok installs its own Mac sandbox. A second sandbox makes macOS reject the first.
  if (run.cli === 'grok' && run.args[0] === '--prompt-file' && !run.native) {
    const sandbox = run.args.indexOf('--sandbox');
    if (
      sandbox < 0 ||
      run.args[run.args.indexOf('--permission-mode') + 1] !== 'dontAsk' ||
      !['todo_write', 'todo_write,web_search'].includes(
        run.args[run.args.indexOf('--tools') + 1]
      ) ||
      run.args.includes('--always-approve') ||
      run.args[sandbox + 1] !== 'uuli' ||
      run.env?.HOME !== run.cwd ||
      run.env?.GROK_HOME !== join(run.cwd, '.grok')
    )
      throw new Error('Grok requires an isolated prompt.');
  }
  if (
    run.native &&
    run.cli === 'grok' &&
    (run.native.provider !== 'grok' ||
      !run.native.current() ||
      run.args[0] !== '--prompt-file' ||
      run.args[run.args.indexOf('--cwd') + 1] !== run.native.folder ||
      run.args[run.args.indexOf('--permission-mode') + 1] !==
        (run.native.reviewMode ? 'plan' : 'auto') ||
      run.args.includes('--always-approve'))
  )
    throw Error('Grok requires a current matching session.');
  if (
    run.cli === 'acp' &&
    ((process.platform === 'win32' && !run.acpBridge) ||
      !run.acp ||
      run.native ||
      !run.driver ||
      run.env ||
      run.prewarm ||
      run.args.length ||
      run.input)
  )
    throw Error('Invalid ACP invocation.');
  watcher?.(run);
  if (standIn) return standIn(run);
  if (isSandboxed()) throw new NoAiInSandbox();
  const path = await pathList();
  if (run.signal?.aborted) return { code: null, stdout: '', stderr: 'stopped', timedOut: false };
  if (
    run.native &&
    (process.platform !== 'darwin' ||
      (run.cli !== 'agy' && run.cli !== 'grok' && !run.driver) ||
      run.native.provider !== run.cli ||
      run.ownSetup ||
      run.args[0] !==
        (run.cli === 'codex'
          ? 'app-server'
          : run.cli === 'agy'
            ? run.driver
              ? 'acp'
              : '--input-format'
            : run.cli === 'grok'
              ? '--prompt-file'
              : '-p') ||
      !run.native.current())
  )
    throw Error('Native work session ended.');
  const env = { ...callEnv(run.agent, path), ...run.env };
  const verified = run.codexKeychain ? await verifiedCodex(run, env.PATH) : undefined;
  try {
    if (verified) await requireKeychain(run);
    if (run.signal?.aborted) return { code: null, stdout: '', stderr: 'stopped', timedOut: false };
    let verifyClaude: DriverHost['verifyClaude'];
    if (
      process.platform === 'darwin' &&
      defaultClaudeChat(run, env) &&
      (await supportsConfigMask())
    ) {
      const { claudeChatIdentity } = await import('../agent-tools.ts');
      verifyClaude = await claudeChatIdentity(run.agent, run.signal);
      if (run.signal?.aborted)
        return { code: null, stdout: '', stderr: 'stopped', timedOut: false };
    }
    if (
      (run.prewarm || run.warmSelection) &&
      accountDesktop() &&
      defaultClaudeChat(run, env) &&
      ownProfileDir(join(homedir(), '.claude'))
    ) {
      const tool = findTool('claude', (env.PATH ?? '').split(delimiter));
      if (tool && !tool.args.length) {
        const binary = realpathSync(tool.file);
        const { claudeChatIdentity } = await import('../agent-tools.ts');
        if (run.prewarm) {
          verifyClaude = await claudeChatIdentity(run.agent, run.signal);
        } else if (run.warmSelection) {
          const { preparedClaude } = await import('./claude-warm.ts');
          const matched = preparedClaude(run.warmSelection, binary);
          if (matched)
            verifyClaude =
              process.platform === 'win32'
                ? matched
                : await claudeChatIdentity(run.agent, run.signal);
        }
        if (run.signal?.aborted)
          return { code: null, stdout: '', stderr: 'stopped', timedOut: false };
        if (verifyClaude) return await runProcess(run, env, undefined, verifyClaude, binary);
      }
    }
    if (run.prewarm && process.platform !== 'darwin') throw Error('No verified Claude startup.');
    return await runProcess(run, env, verified?.file, verifyClaude);
  } finally {
    verified?.release();
  }
}

/** How long a stopped process gets to end before it is ended outright, and then how long its pipes get to close. */
export const STOP_GRACE_MS = 5_000;

// Share the provider’s command rules and instructions directly. The chat still has
// its own MCP configuration, history and cache. Never write a second rule store.
export function useCodexRules(profile: string, home: string) {
  if (profile === home) return;
  for (const name of ['rules', 'AGENTS.md', 'AGENTS.override.md', 'skills', 'hooks.json']) {
    const source = join(profile, name);
    if (lstatSync(source, { throwIfNoEntry: false })) symlinkSync(source, join(home, name));
  }
}

const setupDirs = ['plugins', 'hooks', 'skills'];

// Each prompt gets private caches and temp files. Never copy a credential.
// Path-bound keyrings keep their original profile identity under the same file restrictions.
export function turnHome(
  cli: Exclude<AgentCli, 'grok' | 'agy' | 'acp' | 'ollama' | 'lmstudio'>,
  home: string,
  profile: string,
  folder: string,
  env: NodeJS.ProcessEnv,
  setup = false,
  native = false,
  trusted = false
) {
  if (trusted && native) {
    env.HOME = home;
    if (cli === 'codex') env.CODEX_HOME = profile;
    return;
  }
  env.TMPDIR = folder;
  env.HOME = folder;
  env.XDG_CACHE_HOME = join(folder, '.cache');
  if (cli === 'claude') {
    // Apple's security tool resolves the login Keychain from HOME. The file sandbox
    // still blocks the user's history and settings, including writes to the profile.
    env.HOME = home;
    env.CLAUDE_CODE_TMPDIR = folder;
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
    (setup && native) ||
    (config.cli_auth_credentials_store && config.cli_auth_credentials_store !== 'file')
  ) {
    env.CODEX_HOME = profile;
    // A keyring-bound profile must stay intact. Override its default on the command line.
    return config.model_reasoning_effort === 'persistent' ? 'low' : undefined;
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
  if (setup) {
    // Codex exec needs a writable home even for ephemeral, read-only requests.
    // Link just the setup paths the sandbox already lets the user opt into.
    // Leave history, caches and startup writes in the disposable turn folder.
    for (const name of ['config.toml', ...setupDirs]) {
      const source = join(profile, name);
      const entry = lstatSync(source, { throwIfNoEntry: false });
      if (!entry) continue;
      if (name === 'config.toml' ? !entry.isFile() : !entry.isDirectory())
        throw Error('Invalid Codex setup entry.');
      symlinkSync(source, join(dir, name));
    }
    return config.model_reasoning_effort === 'persistent' ? 'low' : undefined;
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
    'openai_base_url',
    ...(native ? ['web_search', 'personality', 'agents', 'skills', 'plugins'] : [])
  ];
  const kept = Object.fromEntries(Object.entries(config).filter(([key]) => keys.includes(key)));
  // Import capability preferences, never an entire shell environment, project trust or MCP config.
  if (native && config.features && typeof config.features === 'object') {
    const supported = new Set([
      'view_image',
      'browser_use',
      'computer_use',
      'hooks',
      'plugins',
      'multi_agent',
      'goals',
      'web_search_request'
    ]);
    kept.features = Object.fromEntries(
      Object.entries(config.features).filter(([k, v]) => supported.has(k) && typeof v === 'boolean')
    );
  }
  // Background calls have no chat selection. Explicit chat efforts still take precedence.
  if (kept.model_reasoning_effort === 'persistent') kept.model_reasoning_effort = 'low';
  writeFileSync(join(dir, 'config.toml'), stringify(kept), { mode: 0o600, flag: 'wx' });
}

export function defaultClaudeChat(run: CliRun, env: NodeJS.ProcessEnv) {
  return (
    run.cli === 'claude' &&
    run.agent.cli === 'claude' &&
    !!run.driver &&
    !run.native &&
    !run.ownSetup &&
    run.args[0] === '-p' &&
    !env.CLAUDE_CONFIG_DIR &&
    !env.CLAUDE_CODE_OAUTH_TOKEN &&
    !Object.keys(env).some(
      (key) => key.startsWith('ANTHROPIC_') || key.startsWith('CLAUDE_CODE_USE_')
    )
  );
}

// Claude retries a permission error on every launch. Keep the file private and report it absent.
const hideConfig =
  '(deny file-read* file-test-existence (with errno ENOENT) (literal (param "PRIVATE_CONFIG")))';
let maskSupport: Promise<boolean> | undefined;
function supportsConfigMask() {
  return (maskSupport ??= runTool(
    '/usr/bin/sandbox-exec',
    [
      '-D',
      'PRIVATE_CONFIG=/var/empty/.claude.json',
      '-p',
      '(version 1)(allow default)' + hideConfig,
      '/usr/bin/true'
    ],
    {
      cwd: '/',
      env: { PATH: '/usr/bin:/bin', HOME: '/var/empty' },
      timeoutMs: 2000,
      maxBuffer: 4096
    }
  )
    .then((result) => result.ok)
    .catch(() => false));
}

// Restrict the whole process tree, including Claude calls with approved external tools.
export function providerBox(
  cli: Exclude<AgentCli, 'grok' | 'agy' | 'acp' | 'ollama' | 'lmstudio'>,
  home: string,
  profile: string,
  folder: string,
  {
    setup,
    images = [],
    bound,
    command = [],
    hideClaudeConfig,
    verifiedCodex
  }: {
    setup?: boolean;
    images?: string[];
    bound?: boolean;
    command?: readonly string[];
    hideClaudeConfig?: boolean;
    verifiedCodex?: string;
  } = {}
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
    // Only the system security tool can open the login database. Claude, shell
    // tools and other Apple binaries still cannot read or write it. Prompt runs
    // allow security to persist OAuth token refreshes via Keychain lock and swap files.
    const loginDb = join(home, 'Library/Keychains/login.keychain-db');
    args.push('-D', 'LOGIN_DB=' + loginDb);
    if (command[0] === '-p') {
      // Claude serializes refreshes across processes before rotating the Keychain item.
      // Match direct children only. Keep the actual profile path out of the policy source.
      const parent = '/[^/]+'.repeat(profile.split('/').filter(Boolean).length);
      const nonce = '[0-9a-f]'.repeat(8);
      rules.push(
        `(allow file-read* file-write* (require-all (subpath (param "PROFILE")) (regex #"^${parent}/[.]oauth_refresh[.]lock([.]owner([.]tmp[.]${nonce})?)?$")))`
      );
      args.push('-D', 'KEYCHAIN_DIR=' + join(home, 'Library/Keychains'));
      rules.push(
        '(allow file-read* file-write* (require-all (process-attribute is-platform-binary) (process-path "/usr/bin/security") (literal (param "LOGIN_DB"))))',
        '(allow file-read* file-write* (require-all (process-attribute is-platform-binary) (process-path "/usr/bin/security") (subpath (param "KEYCHAIN_DIR")) (regex #"/\\.fl[0-9A-Fa-f]+$")))',
        '(allow file-read* file-write* (require-all (process-attribute is-platform-binary) (process-path "/usr/bin/security") (subpath (param "KEYCHAIN_DIR")) (regex #"/login\\.keychain-db\\.[^/]+$")))',
        '(allow file-read* file-write* (require-all (process-attribute is-platform-binary) (process-path "/usr/bin/security") (subpath (param "KEYCHAIN_DIR")) (regex #"/lck~[^/]+$")))'
      );
    } else {
      rules.push(
        '(allow file-read* (require-all (process-attribute is-platform-binary) (process-path "/usr/bin/security") (literal (param "LOGIN_DB"))))'
      );
    }
    if (bound) allow(join(profile, '.claude.json'));
    // Keychain confirms the login. Claude reads the default account's email from ~/.claude.json.
    const status =
      command.length === 3 &&
      command[0] === 'auth' &&
      command[1] === 'status' &&
      command[2] === '--json';
    if (setup || (status && !bound)) allow(join(home, '.claude.json'));
    if (setup) allow(join(profile, 'settings.json'));
  }
  if (setup) for (const dir of setupDirs) allow(join(profile, dir), 'subpath');
  for (const image of images) allow(image);
  rules.push('(deny file-read* file-write* (regex #"/uuli-ai-[^/]+(/|$)"))');
  allow(folder, 'subpath', 'file-read* file-write*');
  if (cli === 'claude' && hideClaudeConfig && !bound && !setup && command[0] === '-p') {
    args.push('-D', 'PRIVATE_CONFIG=' + join(home, '.claude.json'));
    rules.push(hideConfig);
  }
  if (cli === 'codex' && command[0] === 'app-server' && verifiedCodex && !setup && !bound) {
    args.push(
      '-D',
      'CODEX_BIN=' + verifiedCodex,
      '-D',
      'SIGNED_BIN=' + dirname(verifiedCodex),
      '-D',
      'TOOL_HOST=' + join(dirname(verifiedCodex), 'codex-code-mode-host'),
      '-D',
      'LOGIN_DB=' + join(home, 'Library/Keychains/login.keychain-db')
    );
    rules.push(
      '(allow file-read* (literal (param "CODEX_BIN")) (literal (param "TOOL_HOST")))',
      '(deny file-write* (subpath (param "SIGNED_BIN")) (literal (param "LOGIN_DB")))',
      '(deny process-exec)',
      '(allow process-exec (literal (param "CODEX_BIN")) (literal (param "TOOL_HOST")))',
      '(allow file-read-data (require-all (process-path (param "CODEX_BIN")) (literal (param "LOGIN_DB"))))'
    );
  }
  return ['-D', 'HOME=' + home, '-D', 'PROFILE=' + profile, ...args, '-p', rules.join('\n')];
}

export function cliVersion(output: string) {
  const banner = output.trim();
  // Unified Grok adds the public release after its build hash. Keep only
  // the executable version, never the hash, secondary release or channel.
  const grok =
    /^grok (\d{1,5}\.\d{1,5}\.\d{1,5}) \([0-9a-f]{12}(?:, public \d{1,5}\.\d{1,5}\.\d{1,5})?\)(?: \[(?:stable|unified)\])?$/i.exec(
      banner
    );
  if (grok) return grok[1];
  return (
    /^(?:(?:codex-cli|grok) )?(\d{1,5}\.\d{1,5}\.\d{1,5})(?: \(Claude Code\)| \(build\))?$/i.exec(
      banner
    )?.[1] ?? null
  );
}

const versions = new Map<AgentCli, { id: string; value: Promise<string | null> }>();

// A version check has no profile, prompt, tool token or network access.
export function versionBox(binary: string, home: string) {
  const rules = [
    '(version 1)',
    '(allow default)',
    '(deny network* file-write*)',
    '(deny file-read* (subpath "/Users") (subpath "/Volumes") (subpath "/private/tmp") (subpath "/private/var/folders") (subpath (param "HOME")))',
    '(allow file-read-metadata (literal "/Users") (subpath (param "HOME")))',
    '(allow file-read* (literal (param "BINARY")))'
  ];
  return ['-D', 'BINARY=' + binary, '-D', 'HOME=' + home, '-p', rules.join('\n')];
}

// The version sandbox cannot run npm launchers under the home directory. Match
// the installed package and its exact entry point without running any scripts.
export async function packageVersion(provider: AgentCli, binary: string) {
  const name =
    provider === 'codex'
      ? '@openai/codex'
      : provider === 'claude'
        ? '@anthropic-ai/claude-code'
        : null;
  const entry = provider === 'codex' ? 'bin/codex.js' : 'cli.js';
  if (!name || !binary.endsWith('/node_modules/' + name + '/' + entry)) return null;
  const dir = binary.slice(0, -entry.length);
  const file = await open(
    join(dir, 'package.json'),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  ).catch(() => null);
  if (!file) return null;
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > 65536) return null;
    const pkg = JSON.parse(await file.readFile('utf8'));
    if (pkg?.name !== name || pkg.bin?.[provider] !== entry || typeof pkg.version !== 'string')
      return null;
    return cliVersion(pkg.version) === pkg.version ? (pkg.version as string) : null;
  } catch {
    return null;
  } finally {
    await file.close();
  }
}

// Keep only the latest executable per provider. Concurrent calls share a pending check.
async function noteVersion(provider: AgentCli, file: string, home: string, path?: string) {
  if (!history()) return;
  const binary = await realpath(file);
  const info = await stat(binary);
  const id = [info.dev, info.ino, info.mtimeMs, info.size].join(':');
  let known = versions.get(provider);
  if (known?.id !== id) {
    const value = packageVersion(provider, binary).then(
      (installed) =>
        installed ??
        runTool('/usr/bin/sandbox-exec', [...versionBox(binary, home), binary, '--version'], {
          env: { PATH: path, HOME: '/var/empty' },
          cwd: '/',
          timeoutMs: 5000,
          maxBuffer: 4096
        })
          .then((out) => (out.ok ? cliVersion(out.stdout) : null))
          .catch(() => null)
    );
    known = { id, value };
    versions.set(provider, known);
  }
  record('cli.version', { provider, version: await known.value });
}

const images = codexImages();
process.once('exit', images.close);

async function requireKeychain(run: CliRun) {
  const { chatToolsAvailable, chatPreview } = await import('./chat-driver.ts');
  if (
    !chatToolsAvailable() ||
    process.platform !== 'darwin' ||
    run.cli !== 'codex' ||
    run.agent.cli !== 'codex' ||
    !run.driver ||
    run.ownSetup ||
    run.args[0] !== 'app-server' ||
    !run.args.includes('apps') ||
    run.args[run.args.indexOf('apps') - 1] !== '--enable'
  )
    throw Error('Invalid Keychain request.');
  const preview = await chatPreview(run.agent);
  if (!preview?.connectors || preview.keychain !== true)
    throw Error('Keychain permission changed.');
}

// Launch the exact signed image checked here. Never give the npm wrapper a Keychain exception.
async function verifiedCodex(run: CliRun, path?: string) {
  await requireKeychain(run);
  const tool = findTool('codex', (path ?? '').split(':'));
  if (!tool) throw Error('Codex is unavailable.');
  let source = await realpath(tool.file);
  if (source.endsWith('/node_modules/@openai/codex/bin/codex.js')) {
    const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
    source = join(
      dirname(source),
      '..',
      'node_modules',
      '@openai',
      'codex-darwin-' + process.arch,
      'vendor',
      arch + '-apple-darwin',
      'bin',
      'codex'
    );
  }
  const started = performance.now();
  const pair = await images.acquire(source, run.cwd, async (id, binary) => {
    const check = await runTool(
      '/usr/bin/codesign',
      [
        '--verify',
        '--strict',
        '-R=anchor apple generic and identifier "' +
          id +
          '" and certificate leaf[subject.OU] = "2DC432GLL2" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists',
        binary
      ],
      {
        cwd: '/',
        env: { PATH: '/usr/bin:/bin', HOME: '/var/empty' },
        timeoutMs: 10000,
        maxBuffer: 4096
      }
    );
    if (!check.ok) throw Error('Could not verify Codex for Keychain access.');
  });
  record('codex.startup', { phase: pair.mode, ms: Math.round(performance.now() - started) });
  return pair;
}

export function applyNativeEnvironment(run: CliRun, env: NodeJS.ProcessEnv) {
  if (!run.native) return;
  if (alternateAgyProfile(run.agent)) throw Error(AGY_NATIVE_NOTICE);
  env.HOME = realpathSync(homedir());
  env.SHELL = '/bin/zsh';
  // GUI apps and servers launched by the provider can outlive the turn.
  env.TMPDIR = tmpdir();
  delete env.XDG_CACHE_HOME;
  Object.assign(env, nativeEnvironment);
  if (run.native.cargoTarget) env.CARGO_TARGET_DIR = run.native.cargoTarget;
  if (run.native.githubDirectory) {
    delete env.GH_TOKEN;
    delete env.GITHUB_TOKEN;
    env.GH_CONFIG_DIR = run.native.githubDirectory;
  }
  if (run.cli === 'grok' && run.native.trusted) {
    for (const key of ['GROK_MEMORY', 'GROK_SUBAGENTS', 'GROK_WORKFLOWS', 'GROK_WEB_FETCH'])
      delete env[key];
  }
}

function runProcess(
  run: CliRun,
  env: NodeJS.ProcessEnv,
  verified?: string,
  verifyClaude?: DriverHost['verifyClaude'],
  guestClaude?: string
): Promise<CliOut> {
  return new Promise((resolve, reject) => {
    let file: string = run.cli;
    let args = run.args;
    let executable = guestClaude ?? file;
    let prefix: string[] = [];
    const windows =
      run.prewarm && process.platform === 'win32' && guestClaude && verifyClaude
        ? windowsClaude(guestClaude, run.cwd, env)
        : undefined;
    if (windows) ({ file, prefix } = windows);
    if (run.cli === 'acp' && run.acp) {
      executable = run.acp.binary;
      ({ file, prefix } = acpLaunch(run.acp, run.cwd, env, run.acpBridge));
    }
    if (run.prewarm && process.platform === 'linux') {
      if (!guestClaude || !verifyClaude) throw Error('Unverified Claude executable.');
      ({ file, prefix } = linuxClaude(guestClaude, run.cwd, env));
    }
    if (
      process.platform === 'darwin' &&
      run.cli !== 'grok' &&
      run.cli !== 'agy' &&
      run.cli !== 'acp' &&
      run.cli !== 'ollama' &&
      run.cli !== 'lmstudio' &&
      (run.cli === 'claude'
        ? args[0] === '-p' || (args[0] === 'auth' && args[1] === 'status')
        : args[0] === 'exec' || args[0] === 'app-server')
    ) {
      const home = realpathSync(homedir());
      const profile = realpathSync(run.agent.profileDir ?? defaultProfileDir(home, run.cli));
      if (!ownProfileDir(profile, home) || profile === home)
        throw new Error('Invalid provider profile.');
      const folder = realpathSync(run.cwd);
      const tool = findTool(run.cli, (env.PATH ?? '').split(':'));
      if (!tool) throw Object.assign(new Error('AI app is not installed.'), { code: 'ENOENT' });
      const provider = run.cli;
      void noteVersion(provider, tool.file, home, env.PATH).catch(() =>
        record('cli.version', { provider, version: null })
      );
      const setup = run.ownSetup === true;
      const cleanup = maintenance.has(run);
      const fallback = turnHome(
        run.cli,
        home,
        profile,
        folder,
        env,
        setup,
        cleanup || !!run.native,
        cleanup || run.native?.trusted
      );
      if (fallback && !args.some((arg) => arg.startsWith('model_reasoning_effort='))) {
        args = [
          args[0],
          '-c',
          'model_reasoning_effort=' + JSON.stringify(fallback),
          ...args.slice(1)
        ];
      }
      // A bare enabled=false for a server absent from this config fails Codex's
      // transport validation. Keep disabling system and managed servers by name.
      if (
        run.cli === 'codex' &&
        env.CODEX_HOME &&
        env.CODEX_HOME !== profile &&
        !setup && // Opted-in turns link the same config. Keep the original server flags and effort.
        run.argsForCodexHome
      )
        args = run.argsForCodexHome(env.CODEX_HOME);
      if (
        run.driver &&
        !run.native &&
        !cleanup &&
        provider === 'codex' &&
        env.CODEX_HOME === profile
      )
        throw new Error('Interactive chat needs an isolated Codex profile.');
      if (verified) env.HOME = home;
      executable = verified ?? tool.file;
      if (cleanup) file = executable;
      else if (run.native) {
        if (provider === 'codex') useCodexRules(profile, env.CODEX_HOME!);
        // The provider applies its own command policy. Nested Seatbelt profiles cannot do this.
        file = executable;
        if (provider === 'claude') {
          delete env.CLAUDE_CODE_DISABLE_CLAUDE_MDS;
          if (run.native.trusted) delete env.CLAUDE_CODE_DISABLE_AUTO_MEMORY;
        }
      } else {
        file = '/usr/bin/sandbox-exec';
        prefix = [
          ...providerBox(run.cli, home, profile, folder, {
            setup,
            images: run.images?.map((p) => realpathSync(p)),
            bound: env.CODEX_HOME === profile || !!env.CLAUDE_CONFIG_DIR,
            command: args,
            hideClaudeConfig: !!verifyClaude,
            verifiedCodex: verified
          }),
          executable
        ];
      }
    }
    applyNativeEnvironment(run, env);
    function launch(command: string[]) {
      if (run.prewarm && process.platform === 'win32' && !windows?.current())
        throw Error('No verified Windows startup.');
      if (guestClaude && !run.prewarm) {
        const current = findTool('claude', (env.PATH ?? '').split(delimiter));
        if (!current || current.args.length || realpathSync(current.file) !== guestClaude)
          throw Error('Claude changed during startup.');
      }
      if (run.native && !run.native.current()) throw Error('Native checkout changed.');
      // A pooled ACP front outlives a turn. Give it a separate empty directory,
      // never a providerTemp with attachments or another turn's bearer files.
      function spawnCli(cwd: string, childEnv: NodeJS.ProcessEnv) {
        return spawnTool(file, [...prefix, ...command], {
          cwd,
          env: childEnv,
          stdio: ['pipe', 'pipe', 'pipe']
        });
      }
      const cwd =
        run.native && (run.native.trusted || run.native.provider !== 'codex')
          ? run.native.folder
          : run.cwd;
      const proc =
        run.cli === 'agy' && run.driver && !run.native
          ? startAgyFront(run.agent, env, spawnCli)
          : spawnCli(cwd, env);
      // Do not interrupt a provider on wake. A child which exited during sleep
      // can still have final output queued for its normal close handler.
      const unregister = powerClock.on((event) => {
        if (event !== 'system:did-wake' || !proc.pid || proc.exitCode !== null || proc.signalCode)
          return;
        try {
          process.kill(proc.pid, 0);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === 'ESRCH')
            record('desktop.runtime', { event: 'child-exited' });
        }
      });
      proc.once('close', unregister);
      return proc;
    }
    if (run.driver) {
      void runDriver(
        run,
        run.driver,
        { env, executable, verifyClaude, windowsLoginCurrent: windows?.current },
        (extra) => launch(extra ?? args) as ReturnType<DriverHost['start']>
      ).then(resolve, reject);
      return;
    }
    const child = launch(args);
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
      timer?.stop();
      run.turnTime?.stop();
      child.kill('SIGTERM');
      later.push(
        setTimeout(() => child.exitCode === null && child.kill('SIGKILL'), STOP_GRACE_MS),
        setTimeout(() => finish(null), 2 * STOP_GRACE_MS)
      );
    };
    const expire = () => {
      timedOut = true;
      stop();
    };
    const timer = run.turnTime ? undefined : activeDeadline(run.ms, expire, run.decisionScope);
    run.turnTime?.start(expire);
    run.signal?.addEventListener('abort', stop, { once: true });
    const stream = run.streamInput && child.stdin ? run.streamInput(child.stdin) : undefined;
    const line = (text: string) => {
      stream?.line(text);
      if (run.onLine && text.trim()) run.onLine(text);
    };
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      timer?.stop();
      run.turnTime?.stop();
      for (const t of later) clearTimeout(t);
      run.signal?.removeEventListener('abort', stop);
      child.stdout?.destroy();
      child.stderr?.destroy();
      line(pending);
      stream?.close();
      resolve({ code, stdout, stderr, timedOut });
    };
    child.stdout?.on('data', (d: Buffer) => {
      const text = d.toString();
      stdout += text;
      if (!run.onLine && !stream) return;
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
      timer?.stop();
      run.turnTime?.stop();
      for (const t of later) clearTimeout(t);
      run.signal?.removeEventListener('abort', stop);
      stream?.close();
      reject(e);
    });
    child.on('close', (code) => finish(code));
    if (run.signal?.aborted) stop();
    else if (stream) child.stdin?.write(run.input);
    else child.stdin?.end(run.input);
  });
}

// The driver owns framing only. The runner still owns the Mac sandbox, deadline and teardown.
async function runDriver(
  run: CliRun,
  driver: ChatDriver,
  options: Pick<DriverHost, 'env' | 'executable' | 'verifyClaude' | 'windowsLoginCurrent'>,
  launch: DriverHost['start']
): Promise<CliOut> {
  const lifetime = new AbortController();
  const signal = lifetime.signal;
  let child: ReturnType<DriverHost['start']> | undefined;
  let timedOut = false;
  const events = new DriverSummary();
  const emit: DriverHost['emit'] = (event) => {
    if (signal.aborted) return;
    events.add(event);
    run.onLine?.(JSON.stringify(event));
  };
  const abort = () => lifetime.abort();
  const expire = () => {
    timedOut = true;
    abort();
  };
  const start: DriverHost['start'] = (args) => {
    if (child || signal.aborted || (args && run.cli !== 'claude'))
      throw new Error('Invalid chat launch');
    child = launch(args);
    child.on('error', abort);
    child.stdin.on('error', abort);
    child.stderr.resume();
    return child;
  };
  function stopProcess(process: ReturnType<DriverHost['start']>) {
    if (process.exitCode !== null || process.signalCode !== null) return;
    process.stdin.end();
    process.kill('SIGTERM');
    const kill = setTimeout(() => process.kill('SIGKILL'), STOP_GRACE_MS);
    kill.unref();
    process.once('exit', () => clearTimeout(kill));
  }
  const detach = () => {
    if (!child || signal.aborted) throw Error('No active provider');
    const process = child;
    if (run.cli === 'agy') {
      child.off('error', abort);
      child.stdin.off('error', abort);
    }
    child = undefined;
    return () => stopProcess(process);
  };
  let cleanup: (() => Promise<void>) | undefined;
  const stopped = new Promise<boolean>((resolve) =>
    signal.addEventListener('abort', () => resolve(false), { once: true })
  );
  run.signal?.addEventListener('abort', abort, { once: true });
  if (run.signal?.aborted) abort();
  const timer = run.turnTime ? undefined : activeDeadline(run.ms, expire, run.decisionScope);
  run.turnTime?.start(expire);
  try {
    const ok =
      !signal.aborted &&
      (await Promise.race([
        driver({
          ...options,
          prepareClaudeAccountOnly:
            run.prewarm && process.platform === 'win32' && !options.windowsLoginCurrent,
          checkCodexSignIn: run.cli === 'codex' && process.platform === 'linux',
          start,
          emit,
          signal,
          detach,
          onStop: (fn) => {
            cleanup = fn;
          }
        }),
        stopped
      ]));
    return { code: ok && !signal.aborted ? 0 : 1, stdout: events.stdout(), stderr: '', timedOut };
  } finally {
    timer?.stop();
    run.turnTime?.stop();
    run.signal?.removeEventListener('abort', abort);
    abort();
    if (child && cleanup) await cleanup().catch(() => {});
    if (child) stopProcess(child);
  }
}
