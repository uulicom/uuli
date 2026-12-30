import { repairProfile } from '#lib/server/profile-permissions.ts';
import { record } from '#lib/server/diagnostics.ts';
import type { Fields } from '#lib/server/diagnostic-events.ts';
import { chatTarget, chatAgent, idOf, localWithoutFolder } from '#lib/server/chat-models.ts';
import { providerHealth, recovered } from '#lib/server/ai/health.ts';
import { installationProgress, installProvider } from '#lib/server/ai/provider-install.ts';
import { lmStudioReady } from '#lib/server/ai/lmstudio.ts';
import { ollamaReady } from '#lib/server/ai/ollama.ts';
import { grokReady, grokSupported } from '#lib/server/grok-login.ts';
import { homedir } from 'node:os';
import { mkdir, lstat } from 'node:fs/promises';
import { defaultProfileDir, detectAgents } from '@uuli/funnel';
import { startLogin, loginProgress, type LoginWatch } from '#lib/server/provider-login.ts';
import { join } from 'node:path';
import { memory } from '@uuli/memory';
import { here } from '#lib/server/words.ts';
import {
  installedLinux,
  desktopDev,
  interactiveSignIn,
  readHome,
  NO_HOME
} from '#lib/server/homes.ts';
import { error, json } from '@sveltejs/kit';
import type { AgentChoice, AccessChoice } from '@uuli/contract';
import { isSandboxed, os, pathList, spawnTool, type Os } from '@uuli/platform';
import { grantFor, profileId, provision, TOKEN_SERVICE } from '#lib/server/mcp-grants.ts';
import {
  agentEnv,
  windowsProfileEnv,
  ForeignProfileError,
  ownProfileDir,
  grokProfile
} from '#lib/server/agent-env.ts';
import { claudeServers, claudeSessionReady, uuliKeyInFile } from '#lib/server/agent-tools.ts';

type Probe = { ok: boolean; out: string; failure?: 'timeout' | 'missing' | 'permission' };
type ConnectRunner = (
  cmd: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  input?: string,
  watch?: LoginWatch
) => Promise<Probe>;

let standIn: ConnectRunner | null = null;

/** For tests: every setup command and probe goes to `runner`. `null` takes it away. */
export function _useConnectRunner(runner: ConnectRunner | null): void {
  standIn = runner;
}

/** In a sandbox with no stand-in this throws, so no test or hand check changes a real AI app's setup. */
function run(
  cmd: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  input?: string,
  watch?: LoginWatch
) {
  if (standIn) return standIn(cmd, args, env, input, watch);
  if (isSandboxed()) throw new Error('No AI app setup in a sandbox: call _useConnectRunner first');
  return new Promise<Probe>((resolve) => {
    const child = spawnTool(cmd, args, {
      windowsHide: true,
      env,
      timeout: watch ? 0 : 20_000,
      signal: watch?.signal,
      killSignal: 'SIGKILL',
      ...(watch ? { cwd: homedir() } : {})
    });
    let out = '';
    let err = '';
    child.stdout?.on('data', (d) => {
      if (watch) return watch.output('stdout', String(d));
      if (out.length < 1024 * 1024) out += d;
    });
    child.stderr?.on('data', (d) => {
      if (watch) return watch.output('stderr', String(d));
      if (err.length < 16384) err += d;
    });
    // A missing CLI fires `error` and may never close; the first answer wins.
    child.on('error', (e: NodeJS.ErrnoException) =>
      resolve({
        ok: false,
        out: out.trim() || err.trim(),
        failure:
          e.code === 'ENOENT'
            ? 'missing'
            : e.code === 'EPERM' || e.code === 'EACCES'
              ? 'permission'
              : undefined
      })
    );
    child.on('close', (code, signal) =>
      resolve({
        ok: code === 0,
        out: out.trim() || err.trim(),
        failure: !watch && child.killed && signal === 'SIGKILL' ? 'timeout' : undefined
      })
    );
    child.stdin?.on('error', () => {});
    if (watch) {
      const closeInput = () => child.stdin?.end();
      watch.signal.addEventListener('abort', closeInput, { once: true });
      child.once('close', () => {
        watch.signal.removeEventListener('abort', closeInput);
        closeInput();
      });
    } else child.stdin?.end(input);
  });
}

/**
 * Claude's settings only contain the keyring lookup. A Linux token travels
 * through a pipe, never a process argument. Emit only a profile-shaped key.
 */
function headersHelper(id: string, system: Os = os) {
  if (!/^[a-f0-9]{32}$/.test(id)) throw new Error('Invalid Uuli profile');
  if (system === 'linux')
    return `/usr/bin/secret-tool lookup -- uuli-service ${TOKEN_SERVICE} uuli-account uuli-${id} | /usr/bin/sed -nE 's/^${id}[.][a-zA-Z0-9_-]{43}$/{"Authorization":"Bearer &"}/p'`;
  return `printf '{"Authorization":"Bearer %s"}' "$(/usr/bin/security find-generic-password -s ${TOKEN_SERVICE} -a uuli-${id} -w)"`;
}

// Claude Code 2.1.325 parses a dash as literal JSON. Pass a single argument on
// every Mac version. Only Uuli-built, keyless configurations belong in argv.
function claudeRegistration(url: string, helper?: string) {
  return [
    'mcp',
    'add-json',
    '--scope',
    'user',
    'uuli',
    JSON.stringify({ type: 'http', url, headersHelper: helper })
  ];
}

type ClaudeCommand = { args: string[]; input?: string };

// The old entry can contain a bearer token, custom headers or an arbitrary command.
// Rebuild only recognized local entries. Never copy profile JSON into process arguments.
function restoreArgs(system: Os, previous: unknown, id: string): ClaudeCommand | undefined {
  if (system === 'win32') {
    // Only undo a known Uuli registration. Never reinsert an old inline key.
    const server = previous as Record<string, unknown> | null;
    if (!server || typeof server !== 'object') return;
    if (server.type === 'stdio' && Array.isArray(server.args)) {
      const port = server.args[3];
      if (typeof port !== 'string' || !validPort(port)) return;
      const bridge = windowsBridge(id, port);
      if (!isBridge(server, bridge)) return;
      return windowsClaude(bridge);
    }
    if (
      server.type !== 'http' ||
      typeof server.url !== 'string' ||
      !/^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d{1,5})?\/mcp$/.test(server.url) ||
      Object.keys(server).some((k) => !['type', 'url', 'headers'].includes(k))
    )
      return;
    const headers = server.headers;
    if (
      headers !== undefined &&
      (!headers ||
        typeof headers !== 'object' ||
        Object.keys(headers).length !== 1 ||
        Object.keys(headers)[0].toLowerCase() !== 'authorization')
    )
      return;
    const port = /:(\d+)\/mcp$/.exec(server.url)?.[1] ?? '80';
    return validPort(port) ? windowsClaude(windowsBridge(id, port)) : undefined;
  }
  if (!previous || typeof previous !== 'object' || Array.isArray(previous)) return;
  const {
    type,
    url,
    headersHelper: helper,
    headers,
    ...extra
  } = previous as Record<string, unknown>;
  if (
    type !== 'http' ||
    typeof url !== 'string' ||
    !/^http:\/\/(?:127\.0\.0\.1|localhost)(?::[0-9]{1,5})?\/mcp$/.test(url) ||
    Object.keys(extra).length
  )
    return;
  const expected = headersHelper(id, system);
  if (helper !== undefined && helper !== expected) return;
  if (headers !== undefined) {
    // Migrate a legacy inline Authorization header to the profile's Keychain helper.
    if (
      !headers ||
      typeof headers !== 'object' ||
      Array.isArray(headers) ||
      Object.keys(headers).length !== 1 ||
      Object.keys(headers)[0].toLowerCase() !== 'authorization'
    )
      return;
    return { args: claudeRegistration(url, expected) };
  }
  return { args: claudeRegistration(url, helper === undefined ? undefined : expected) };
}

const validPort = (value: string) =>
  /^\d{1,5}$/.test(value) && Number(value) > 0 && Number(value) <= 65535;

function stdioArgs(id: string, port: string) {
  return ['--disable-sigusr1', join(process.cwd(), 'mcp-bridge.mjs'), id, port];
}

function windowsBridge(id: string, port: string) {
  return { type: 'stdio', command: process.execPath, args: stdioArgs(id, port) };
}

function windowsClaude(bridge: ReturnType<typeof windowsBridge>): ClaudeCommand {
  return { args: ['mcp', 'add-json', '--scope', 'user', 'uuli', JSON.stringify(bridge)] };
}

function isBridge(
  server: Record<string, unknown> | undefined,
  bridge: ReturnType<typeof windowsBridge>
) {
  return (
    server?.type === bridge.type &&
    server.command === bridge.command &&
    JSON.stringify(server.args) === JSON.stringify(bridge.args) &&
    Object.keys(server).every((k) => ['type', 'command', 'args', 'env'].includes(k)) &&
    (server.env === undefined ||
      (server.env !== null && typeof server.env === 'object' && !Object.keys(server.env).length))
  );
}

export function _claudeAddArgs(system: Os, url: string, id: string): ClaudeCommand {
  if (system === 'win32') return windowsClaude(windowsBridge(id, new URL(url).port || '80'));
  return { args: claudeRegistration(url, headersHelper(id, system)) };
}

type Client = AgentChoice & { profileDir: string };

function client(cli: unknown, dir: unknown): Client {
  if (
    (cli !== 'claude' &&
      cli !== 'codex' &&
      cli !== 'agy' &&
      cli !== 'ollama' &&
      cli !== 'lmstudio' &&
      !(cli === 'grok' && (os === 'darwin' || os === 'linux'))) ||
    (dir !== undefined && typeof dir !== 'string')
  )
    error(400, 'Unknown AI profile.');
  const home = readHome() ?? NO_HOME;
  const standard = defaultProfileDir(home, cli);
  const profileDir = dir || standard;
  if (cli === 'grok' ? !grokProfile(profileDir) : !ownProfileDir(profileDir))
    error(400, new ForeignProfileError().message);
  return { cli, profileDir };
}

function parse(out: string) {
  try {
    return JSON.parse(out);
  } catch {
    return null;
  }
}

type Check = Fields<'provider.check'>;
function check(agent: Client, step: Check['step'], connecting = false) {
  const start = performance.now();
  return (reason: Check['reason']) =>
    record(
      'provider.check',
      { provider: agent.cli, step, reason, ms: Math.round(performance.now() - start) },
      reason === 'ready'
        ? 'info'
        : !connecting || ['signed-out', 'missing', 'unregistered'].includes(reason)
          ? 'warn'
          : 'error'
    );
}

async function signInStatus(agent: Client, env: NodeJS.ProcessEnv, connecting = false) {
  const report = check(agent, 'sign-in', connecting);
  let reason: Probe['failure'];
  try {
    const status = await probeSignIn(agent, env, (why) => {
      reason = why;
    });
    report(
      reason ??
        (status === true
          ? 'ready'
          : status === false
            ? 'signed-out'
            : status === 'unavailable'
              ? 'sandbox-unavailable'
              : 'unrecognized')
    );
    return status;
  } catch (e) {
    report('failed');
    throw e;
  }
}

async function probeSignIn(
  agent: Client,
  env: NodeJS.ProcessEnv,
  failure: (why: Probe['failure']) => void
) {
  const cli = agent.cli;
  if (cli === 'grok')
    return grokReady(agent.profileDir, 0, async (args) => {
      await run('grok', args, env);
    });
  if (cli === 'agy') {
    const status = await run('agy', ['login', '--status'], env);
    if (status.failure) {
      failure(status.failure);
      return null;
    }
    if (/not (?:signed|logged) in/i.test(status.out)) return false;
    return status.ok ? true : false;
  }
  const status = await run(
    cli,
    cli === 'claude' ? ['auth', 'status', '--json'] : ['login', 'status'],
    env
  );
  if (status.failure) {
    failure(status.failure);
    return null;
  }
  if (cli === 'claude') {
    const { loggedIn, email } = parse(status.out) ?? {};
    if (loggedIn === false) return false;
    if (!status.ok || loggedIn !== true) return null;
    if (!(await claudeSessionReady(agent, typeof email === 'string' ? email : undefined)))
      return 'unavailable';
    return true;
  }
  if (/^Not logged in\b/im.test(status.out)) return false;
  return status.ok && /^Logged in\b/im.test(status.out) ? true : null;
}

const unavailable =
  'Claude is signed in, but Uuli couldn’t use that sign-in. Check the selected profile or choose another AI.';

async function interactiveClient(cli: unknown, dir: unknown) {
  const home = readHome();
  if (!home || (!standIn && (home !== homedir() || isSandboxed())))
    error(403, `Sign in on your ${here.computer}.`);
  if (
    cli !== 'claude' &&
    cli !== 'codex' &&
    cli !== 'grok' &&
    cli !== 'agy' &&
    cli !== 'ollama' &&
    cli !== 'lmstudio'
  )
    error(400, 'Unknown AI app.');
  const standard = defaultProfileDir(home, cli);
  if (typeof dir !== 'string' || !dir) error(400, 'Choose a profile.');
  if (dir === standard) {
    try {
      await mkdir(standard, { mode: 0o700, recursive: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST')
        error(400, 'Could not create the profile.');
    }
  }
  const agent = client(cli, dir);
  if (!(await lstat(agent.profileDir)).isDirectory()) error(400, 'Choose a profile folder.');
  if (agent.profileDir !== standard) {
    const agents = await detectAgents({ home, foldersOnly: true });
    if (!agents.some((a) => a.cli === cli && a.profiles.some((p) => p.dir === agent.profileDir)))
      error(400, 'Choose a listed profile.');
  }
  return agent;
}

// A notice belongs to a single login. Resolve it again before starting and after
// verification, including when this chat uses a different profile from Settings.
async function recoveryAgent(id: string, chat?: string) {
  const mem = await memory();
  let agent: AgentChoice | undefined;
  if (chat !== undefined) {
    if (!(await mem.db.query('select 1 from chats where id=$1', [chat])).rows.length) return;
    agent = (await chatTarget(chat))?.agent;
  } else {
    const access = await mem.getSetting<AccessChoice>('access');
    if (access?.privateMode || !access?.agent) return;
    agent = access.agent;
  }
  if (!agent) return;
  const health = providerHealth(agent);
  if (health?.issue === 'sign-in' && health.id === id) return agent;
}

function login(agent: Client, env: NodeJS.ProcessEnv, recoveryId?: string, chat?: string) {
  const { cli, profileDir } = agent;
  // Provider sign-in gets no Uuli key, API key, inherited login or shell startup options.
  const clean: NodeJS.ProcessEnv = windowsProfileEnv(env);
  for (const key of [
    'HOME',
    'USER',
    'PATH',
    'TMPDIR',
    'LANG',
    'LC_ALL',
    ...(cli === 'claude'
      ? ['CLAUDE_CONFIG_DIR']
      : cli === 'codex'
        ? ['CODEX_HOME']
        : cli === 'grok'
          ? ['GROK_HOME']
          : [])
  ]) {
    if (env[key]) clean[key] = env[key];
  }
  // Grok's prompt environment deliberately excludes desktop handles.
  // Only interactive sign-in needs access to the browser.
  if (os === 'linux') {
    for (const key of [
      'XDG_RUNTIME_DIR',
      'DBUS_SESSION_BUS_ADDRESS',
      'DISPLAY',
      'WAYLAND_DISPLAY',
      'XAUTHORITY'
    ]) {
      if (process.env[key]) clean[key] = process.env[key];
    }
  }
  const args =
    cli === 'claude'
      ? ['auth', 'login']
      : cli === 'codex' || cli === 'agy'
        ? ['login']
        : ['login', '--oauth'];
  return startLogin(cli, profileDir, async (watch) => {
    const result = await run(cli, args, clean, undefined, watch);
    if (!result.ok || !recoveryId) return result;
    if (watch.signal.aborted || (await signInStatus(agent, env)) !== true) return { ok: false };
    if (!(await recoveryAgent(recoveryId, chat)) || watch.signal.aborted) return { ok: false };
    recovered(agent, recoveryId);
    return { ok: true };
  });
}

function bridgeArgs(url: URL, agent: Client) {
  return stdioArgs(profileId(agent), url.port || '80');
}

async function healthy(
  agent: Client,
  env: NodeJS.ProcessEnv,
  url: URL,
  connecting = false
): Promise<boolean> {
  const report = check(agent, 'mcp', connecting);
  try {
    const ok = await probeConnection(agent, env, url);
    report(ok ? 'ready' : 'unreachable');
    return ok;
  } catch (e) {
    report('failed');
    throw e;
  }
}
async function probeConnection(agent: Client, env: NodeJS.ProcessEnv, url: URL): Promise<boolean> {
  const cli = agent.cli;
  const endpoint = url.origin + '/mcp';
  if (agent.cli === 'claude') {
    const server = claudeServers(agent).uuli as Record<string, unknown> | undefined;
    if (os === 'win32') {
      const bridge = windowsBridge(profileId(agent), url.port || '80');
      return isBridge(server, bridge) && probeBridge(bridge.args, env);
    }
    if (
      server?.type !== 'http' ||
      server.url !== endpoint ||
      server.headersHelper !== headersHelper(profileId(agent))
    )
      return false;
    const r = await run(cli, ['mcp', 'get', 'uuli'], env);
    return (
      r.ok &&
      /^\s*Scope: User\b/im.test(r.out) &&
      /^\s*Status:\s*(?:[✔✓]\s*)?Connected\s*$/im.test(r.out) &&
      r.out.split('\n').some((line) => line.trim() === 'URL: ' + endpoint)
    );
  }

  if (cli === 'agy') {
    const listed = await run('agy', ['mcp', 'list'], env);
    if (!listed.ok || !/\buuli\b/i.test(listed.out)) return false;
    return probeBridge(bridgeArgs(url, agent), env);
  }

  const registration = await run(
    cli,
    cli === 'codex' ? ['mcp', 'get', 'uuli', '--json'] : ['mcp', 'list', '--json'],
    env
  );
  if (!registration.ok) return false;
  const data = parse(registration.out);
  const server =
    cli === 'codex'
      ? data
      : Array.isArray(data) && data.find((s) => s?.name === 'uuli' && s.scope === 'user');
  if (server?.name !== 'uuli' || server.enabled !== true) return false;
  const transport = cli === 'codex' ? server.transport : server;
  const args = bridgeArgs(url, agent);
  if (
    transport?.command !== process.execPath ||
    Object.keys(transport.env ?? {}).length > 0 ||
    transport.env_vars?.length ||
    JSON.stringify(transport.args) !== JSON.stringify(args) ||
    (cli === 'codex' &&
      (transport.type !== 'stdio' || server.enabled_tools != null || server.disabled_tools?.length))
  )
    return false;
  return probeBridge(args, env);
}

// Never execute a command or arguments taken from a settings file.
async function probeBridge(args: string[], env: NodeJS.ProcessEnv) {
  const handshake = [
    {
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'uuli-check', version: '1' }
      }
    },
    { method: 'notifications/initialized' },
    { id: 2, method: 'tools/list', params: {} }
  ]
    .map((message) => JSON.stringify({ jsonrpc: '2.0', ...message }))
    .join('\n');
  // The trusted bridge needs Secret Service. Keep these out of Grok's prompts.
  const bridgeEnv =
    os === 'linux'
      ? {
          ...env,
          DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
          XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR
        }
      : env;
  const probe = await run(process.execPath, args, bridgeEnv, handshake + '\n');
  const [hello, list] = probe.out.trim().split('\n').map(parse);
  return (
    probe.ok &&
    hello?.id === 1 &&
    hello.result?.serverInfo?.name === 'uuli' &&
    list?.id === 2 &&
    Array.isArray(list.result?.tools) &&
    list.result.tools.some((t: { name?: string }) => t.name === 'who_am_i')
  );
}

function signInHelp(agent: Client) {
  // A bare login command targets the default account. Never offer it for a named profile.
  if (agent.profileDir !== defaultProfileDir(readHome() ?? NO_HOME, agent.cli))
    return { message: 'Sign in to this profile in your AI app, then try again.' };
  const loginCommand = agent.cli === 'claude' ? 'claude auth login' : agent.cli + ' login';
  return { message: 'Sign in to this profile, then try again.', loginCommand };
}

// A Dev selection belongs to this database only. Never add, remove or probe the
// installed app's user-wide MCP registration when choosing an AI for Dev.
function devPick(agent: Client) {
  return 'dev-ai:' + agent.cli + ':' + agent.profileDir;
}

export async function GET({ url }) {
  const requestedCli = url.searchParams.get('cli');
  if (
    requestedCli !== 'ollama' &&
    requestedCli !== 'lmstudio' &&
    (await (await memory()).getSetting<AccessChoice>('access'))?.privateMode
  )
    return json(
      {
        ok: false,
        connected: false,
        message: 'Leave Private mode in Settings to connect your AI.'
      },
      { status: 403 }
    );
  const agent = client(requestedCli, url.searchParams.get('profile') || undefined);
  if (agent.cli === 'ollama' || agent.cli === 'lmstudio') {
    const dev = desktopDev();
    if (dev && !(await (await memory()).getSetting<boolean>(devPick(agent))))
      return json({ connected: false, keyInFile: false });
    const status = agent.cli === 'lmstudio' ? await lmStudioReady() : await ollamaReady();
    return json({
      connected: status.ok,
      keyInFile: false,
      ...(status.message ? { message: status.message } : {})
    });
  }
  const env = agentEnv(agent, await pathList());
  const dev = desktopDev();
  if (dev && !(await (await memory()).getSetting<boolean>(devPick(agent))))
    return json({ connected: false, keyInFile: false });
  const status = await signInStatus(agent, env);
  const ready = status === true;
  if (dev)
    return json({
      connected: ready,
      keyInFile: false,
      ...(status === 'unavailable' ? { message: unavailable } : {})
    });
  if (status === false && !interactiveSignIn())
    return json({
      connected: false,
      keyInFile: agent.cli === 'claude' && uuliKeyInFile(agent),
      ...signInHelp(agent)
    });
  const grant = ready && (await grantFor(profileId(agent)));
  if (ready && !grant) check(agent, 'mcp')('unregistered');
  const connected = !!grant && (await healthy(agent, env, url));
  return json({
    connected,
    keyInFile: agent.cli === 'claude' && uuliKeyInFile(agent),
    message:
      status === 'unavailable'
        ? unavailable
        : ready
          ? grant && !connected
            ? 'This profile needs a new connection. Choose Connect to repair it.'
            : undefined
          : 'Choose Connect to check this profile and sign in.'
  });
}

async function profileToken(agent: Client) {
  try {
    return await provision(agent);
  } catch (cause) {
    if (os !== 'linux') throw cause;
    return null;
  }
}

const noKeyring = () =>
  json({
    ok: false,
    connected: false,
    message: 'Uuli couldn’t save this connection. Unlock your desktop keyring and try again.'
  });

/** Only the Connect click may change a user-scope registration. */
export async function POST({ request, url }) {
  const asked = (await request.json()) as Record<string, unknown> | null;
  if (
    !(asked?.action === 'check-chat' && (asked.newChat === true || asked.chat !== undefined)) &&
    asked?.cli !== 'ollama' &&
    asked?.cli !== 'lmstudio' &&
    (await (await memory()).getSetting<AccessChoice>('access'))?.privateMode
  )
    return json(
      {
        ok: false,
        connected: false,
        message: 'Leave Private mode in Settings to connect your AI.'
      },
      { status: 403 }
    );
  if (url.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(url.hostname))
    error(400, 'Connect from Uuli on this computer.');
  if (asked?.action === 'repair-profile') {
    const home = readHome();
    if (
      !home ||
      os === 'win32' ||
      (!standIn && (home !== homedir() || isSandboxed() || process.env.UULI_APP !== '1')) ||
      request.headers.get('origin') !== url.origin ||
      request.headers.get('content-type')?.split(';')[0] !== 'application/json'
    )
      error(403, 'Fix permissions in Uuli on this computer.');
    const ok = await repairProfile(home, asked.cli, asked.profileDir, asked.revision).catch(
      () => false
    );
    return json({ ok });
  }
  const interactive = asked?.interactive === true;
  // Checking a Linux chat login never issues an MCP grant, starts an MCP
  // helper or edits the provider's configuration. The post-login check uses
  // the same action, without starting a second interactive sign-in.
  const checkChat = asked?.action === 'check-chat';
  if (interactive || asked?.action !== undefined) {
    if (
      (!interactiveSignIn() && !standIn) ||
      request.headers.get('origin') !== url.origin ||
      request.headers.get('content-type')?.split(';')[0] !== 'application/json'
    )
      error(403, `Use Connect on this ${here.computer}.`);
    if (checkChat && (asked?.chat !== undefined || asked?.newChat === true)) {
      if ((!installedLinux() && !standIn) || interactive) error(400);
      const { chat, profile, newChat } = asked;
      if (profile !== undefined && (typeof profile !== 'string' || !profile)) error(400);
      if (newChat === true ? chat !== undefined : typeof chat !== 'string' || !chat || !profile)
        error(400);
      const current = await chatAgent(typeof chat === 'string' ? chat : { profile });
      if (!current) return json({ ok: false, message: 'AI unavailable.' }, { status: 403 });
      if (profile && idOf(current.agent) !== profile) error(409, 'The selected login changed.');
      asked.cli = current.agent.cli;
      asked.profileDir =
        current.agent.profileDir ?? defaultProfileDir(readHome() ?? NO_HOME, current.agent.cli);
    }
    if (asked?.action === 'reconnect') {
      // The account must still be selected. A saved login may look valid after a request rejected it.
      const { chat, id } = asked;
      if (typeof id !== 'string' || (chat !== undefined && (typeof chat !== 'string' || !chat)))
        error(400);
      const selected = await recoveryAgent(id, chat);
      if (!selected)
        return json({ ok: false, message: 'The selected AI or its sign-in changed. Try again.' });
      const dir = selected.profileDir || defaultProfileDir(readHome() ?? NO_HOME, selected.cli);
      const agent = await interactiveClient(selected.cli, dir);
      const env = agentEnv(agent, await pathList());
      if (!(await recoveryAgent(id, chat)))
        return json({ ok: false, message: 'The selected AI changed. Try again.' });
      return json(login(agent, env, id, chat), { headers: { 'cache-control': 'no-store' } });
    }
    if (asked?.action === 'install') {
      if (os !== 'darwin') error(403, 'Install your AI app separately on this computer.');
      const cli = asked.cli;
      if (cli !== 'claude' && cli !== 'codex' && cli !== 'grok') error(400, 'Unknown provider.');
      return json(installProvider(cli));
    }
    if (asked?.action === 'progress' || asked?.action === 'cancel')
      return json(
        installationProgress(asked.id) ?? loginProgress(asked.id, asked.action === 'cancel'),
        {
          headers: { 'cache-control': 'no-store' }
        }
      );
    if (checkChat && !installedLinux() && !standIn) error(403, 'Choose a profile in Uuli.');
    if (asked?.action !== undefined && !checkChat) error(400, 'Unknown setup action.');
  }
  // Both Choose and Check all can probe a local service before it has created
  // its default folder. This check neither creates a folder nor grants access.
  if (checkChat && (asked?.cli === 'ollama' || asked?.cli === 'lmstudio')) {
    const home = readHome();
    const { cli, profileDir } = asked;
    if (!home || typeof profileDir !== 'string' || !profileDir) error(400, 'Choose a profile.');
    if (!localWithoutFolder({ cli, profileDir }, home)) {
      if (interactive) await interactiveClient(cli, profileDir);
      else client(cli, profileDir);
    }
    const status = cli === 'lmstudio' ? await lmStudioReady() : await ollamaReady();
    return json({ ok: status.ok, message: status.ok ? 'Ready for chat in Uuli.' : status.message });
  }
  const agent = interactive
    ? await interactiveClient(asked?.cli, asked?.profileDir)
    : client(asked?.cli, asked?.profileDir);
  if (agent.cli === 'ollama' || agent.cli === 'lmstudio') {
    const status = agent.cli === 'lmstudio' ? await lmStudioReady() : await ollamaReady();
    if (!status.ok) return json({ ok: false, message: status.message });
    if (desktopDev()) {
      await (await memory()).setSetting(devPick(agent), true);
      return json({
        ok: true,
        message: (agent.cli === 'lmstudio' ? 'LM Studio' : 'Ollama') + ' is ready for Uuli Dev.'
      });
    }
    if (!(await profileToken(agent))) return noKeyring();
    return json({
      ok: true,
      message:
        (agent.cli === 'lmstudio' ? 'LM Studio' : 'Ollama') +
        ` is connected locally on this ${here.computer}.`
    });
  }
  const env = agentEnv(agent, await pathList());
  if (agent.cli === 'grok') {
    const version = await run('grok', ['--version'], env);
    if (!version.ok || !grokSupported(version.out))
      return json({
        ok: false,
        message: 'Update Grok Build to version 1.0.77 or later and try again.'
      });
  }
  const prior = checkChat ? providerHealth(agent) : undefined;
  const status = await signInStatus(agent, env, true);
  if (status === true && prior?.issue === 'sign-in') recovered(agent, prior.id);
  if (status === 'unavailable') return json({ ok: false, connected: false, message: unavailable });
  if (status === null)
    return json({
      ok: false,
      message:
        'Uuli couldn’t check this profile. Check that the AI app is up to date and try again.'
    });
  if (!status)
    return json(
      interactive ? login(agent, env) : { ok: false, signedOut: true, ...signInHelp(agent) },
      {
        headers: { 'cache-control': 'no-store' }
      }
    );
  if (checkChat) return json({ ok: true, message: 'Ready for chat in Uuli.' });
  if (desktopDev()) {
    await (await memory()).setSetting(devPick(agent), true);
    return json({
      ok: true,
      message: 'Ready for Uuli Dev. Your regular Uuli connection is unchanged.'
    });
  }
  const endpoint = url.origin + '/mcp';
  const id = profileId(agent);
  const token = await profileToken(agent);
  if (!token) return noKeyring();
  const registration = check(agent, 'mcp', true);
  const failed = (message = 'Could not save the connection. Check the profile and try again.') => {
    registration('failed');
    return json({ ok: false, message });
  };
  if (agent.cli === 'claude') {
    const previous = claudeServers(agent).uuli;
    if (previous && !uuliKeyInFile(agent) && (await healthy(agent, env, url))) {
      return json({ ok: true, message: 'Uuli is connected to Claude Code.' });
    }
    const add = _claudeAddArgs(os, endpoint, id);
    const restore = previous ? restoreArgs(os, previous, id) : undefined;
    if (previous && !restore)
      return failed(
        'Claude Code has a custom server named uuli. Check it in Claude Code before reconnecting. Uuli left it unchanged.'
      );
    if (previous && !(await run('claude', ['mcp', 'remove', '--scope', 'user', 'uuli'], env)).ok)
      return failed(
        'Claude Code couldn’t remove the old Uuli connection. Check the selected profile and try again.'
      );
    const added = await run('claude', add.args, env, add.input).catch(() => null);
    if (!added?.ok) {
      if (!restore)
        return failed(
          'Claude Code is signed in but couldn’t register Uuli. Check the selected profile and choose Connect again.'
        );
      const restored = await run('claude', restore.args, env, restore.input).catch(() => null);
      return failed(
        restored?.ok
          ? 'Claude Code couldn’t save the new connection. Uuli restored the previous registration. Choose Connect to retry.'
          : 'Claude Code couldn’t save the new connection or restore the previous one. Choose Connect again to register Uuli.'
      );
    }
  } else {
    const args = [
      'mcp',
      'add',
      ...(agent.cli === 'grok' ? ['--scope', 'user'] : []),
      'uuli',
      '--',
      process.execPath,
      ...bridgeArgs(url, agent)
    ];
    if (!(await run(agent.cli, args, env)).ok) return failed();
  }
  const ok = await healthy(agent, env, url, true);
  const name = {
    claude: 'Claude Code',
    codex: 'Codex',
    grok: 'Grok Build',
    agy: 'Antigravity',
    acp: 'ACP',
    lmstudio: 'LM Studio',
    ollama: 'Ollama'
  }[agent.cli];
  return json({
    ok,
    message: ok
      ? 'Uuli is connected to ' +
        name +
        '. Reload tools or start a new session if it was already open.'
      : 'Saved, but ' + name + ` could not reach Uuli. Check ${here.keychain} access and try again.`
  });
}
