// Grok Build 1.0.77 and later accept private prompt files and stream Claude-shaped messages.
import {
  readlinkSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
  mkdtempSync,
  linkSync,
  rmSync,
  lstatSync
} from 'node:fs';
import { basename, dirname, resolve, join } from 'node:path';
import type { AgentChoice } from '@uuli/contract';
import { isSandboxed, pathList, run } from '@uuli/platform';
import { agentEnv, grokProfile } from '../agent-env.ts';
import { observePlan } from './plan-usage.ts';
import { parseObject } from './tools-used.ts';
import { LIVE_SERVER, type LiveServer } from '../agent-tools.ts';
import { grokSupported, grokReady } from '../grok-login.ts';
import { readHome } from '../homes.ts';
type CliRun = import('./run.ts').CliRun;
type CliRunner = import('./run.ts').CliRunner;

// Grok checks Docker's socket against a fixed deny list. Match a linked socket in the
// disposable home so the sandbox keeps denying it, including on Macs with OrbStack.
export function grokSocketHome(home: string, socket = '/var/run/docker.sock') {
  let target: string;
  try {
    target = resolve(dirname(socket), readlinkSync(socket));
  } catch {
    return;
  }
  if (basename(target) !== 'docker.sock') return;
  mkdirSync(join(home, '.docker'), { mode: 0o700 });
  symlinkSync(dirname(target), join(home, '.docker', 'run'), 'dir');
}

export class GrokSignInRequired extends Error {}

type Turn = {
  agent: AgentChoice;
  native?: CliRun['native'];
  cwd: string;
  system: string;
  prompt: string;
  pictures: { path: string }[];
  search: boolean;
  live?: LiveServer;
  schema: string | null;
  model?: string;
  effort?: string;
  ms: number;
  signal?: AbortSignal;
  turnTime?: CliRun['turnTime'];
  onLine?: CliRun['onLine'];
};

/** The caller removes the whole private directory on every exit, including cancellation. */
export async function grokTurn(t: Turn, runCli: CliRunner) {
  const { cwd, agent, signal, native } = t;
  if (native && (native.provider !== 'grok' || !native.current()))
    throw Error('Grok work session ended.');
  const thread = native?.trusted ? native.thread : undefined;
  const text = thread?.resume ? thread.prompt : t.prompt;
  const home = readHome();
  const profile = home && (agent.profileDir ?? join(home, '.grok'));
  if (!profile || !grokProfile(profile, home)) throw new Error('Grok Build needs its own profile.');
  const dir = join(cwd, '.grok');
  mkdirSync(dir, { mode: 0o700 });
  if (process.platform === 'darwin') grokSocketHome(cwd);
  const env = { HOME: cwd, GROK_HOME: dir, TMPDIR: cwd };
  const base = { cli: 'grok' as const, agent, cwd, input: '', signal, env };
  const version = await runCli({ ...base, args: ['--version'], ms: 5000 });
  if (version.code !== 0 || !grokSupported(version.stdout))
    throw new Error('Update Grok Build to 1.0.77 or later.');

  // Only trusted Developer Mode uses the selected profile beyond its sign-in.
  const auth = join(profile, 'auth.json');
  const ready = await grokReady(profile, t.ms, async (args) => {
    await runCli({ ...base, env: { GROK_HOME: profile }, args, ms: 15000 });
  });
  if (!ready) throw new GrokSignInRequired();
  // Grok accepts directories for read_only. Give it a private directory outside the
  // writable workspace containing a single link to the login, never the real profile.
  const login =
    native?.trusted || process.env.XAI_API_KEY
      ? null
      : mkdtempSync(
          // Linux often mounts /tmp separately. Keep the single hard link
          // beside the login, outside both the profile and the writable turn.
          process.platform === 'linux'
            ? join(dirname(profile), '.uuli-grok-')
            : join(dirname(cwd), 'uuli-grok-')
        );
  try {
    if (login) {
      const file = join(login, 'auth.json');
      linkSync(auth, file);
      if (!lstatSync(file).isFile()) throw new Error('Expected a regular Grok login.');
      symlinkSync(file, join(dir, 'auth.json'));
    }
    const save = (path: string, contents: string) => {
      writeFileSync(path, contents, { flag: 'wx', mode: 0o600 });
      return path;
    };
    if (!native?.trusted) {
      save(
        join(dir, 'config.toml'),
        [
          '[compat.claude]',
          'sessions = false',
          '[compat.cursor]',
          'sessions = false',
          '[compat.codex]',
          'sessions = false',
          'hooks = false',
          'skills = false'
        ].join('\n')
      );
      save(
        join(dir, 'sandbox.toml'),
        [
          '[profiles.uuli]',
          'extends = "strict"',
          'read_only = ' + JSON.stringify(login ? [login] : [])
        ].join('\n')
      );
    }
    const servers = t.live
      ? [
          {
            [LIVE_SERVER]: {
              type: 'http',
              url: t.live.url,
              headers: { Authorization: 'Bearer ' + t.live.token }
            }
          }
        ]
      : [];
    const definition = save(
      join(dir, 'uuli.md'),
      [
        '---',
        'name: uuli',
        'description: Uuli assistant',
        'prompt_mode: extend',
        'mcpServers: ' + JSON.stringify(servers),
        '---',
        ...(native?.trusted && t.live
          ? [
              'For Uuli tools, search for the exact prefix ' +
                LIVE_SERVER +
                '__ and pass that full tool name to use_tool. Only this server is connected to the current chat. Never call the separate uuli__ profile tools. If the scoped tool is missing, explain what you need instead.'
            ]
          : []),
        t.system,
        ''
      ].join('\n')
    );
    const prompt = t.pictures.length
      ? save(
          join(dir, 'prompt.json'),
          JSON.stringify([
            ...t.pictures.map((p) => ({
              type: 'image',
              mimeType: 'image/png',
              data: readFileSync(p.path).toString('base64')
            })),
            { type: 'text', text }
          ])
        )
      : save(join(dir, 'prompt.txt'), text);
    return await runCli({
      ...base,
      native,
      env: native?.trusted ? { GROK_HOME: profile } : env,
      ms: t.ms,
      turnTime: t.turnTime,
      onLine: t.onLine,
      args: [
        '--prompt-file',
        prompt,
        '--agent',
        definition,
        '--output-format',
        'streaming-messages-json',
        '--include-partial-messages',
        '--no-auto-update',
        ...(native
          ? [
              '--cwd',
              native.folder,
              '--permission-mode',
              native.reviewMode ? 'plan' : 'auto',
              ...(thread?.resume ? ['-r', thread.resume] : [])
            ]
          : [
              '--sandbox',
              'uuli',
              '--permission-mode',
              'dontAsk',
              '--no-subagents',
              // An empty list enables all built-ins in some Grok releases.
              '--tools',
              t.search ? 'todo_write,web_search' : 'todo_write',
              ...(t.search ? [] : ['--disable-web-search'])
            ]),
        // The profile's persistent Uuli server is outside this turn's grant.
        ...(native?.trusted && t.live ? ['--deny', 'MCPTool(uuli__*)'] : []),
        ...(t.live ? ['--allow', 'MCPTool(' + LIVE_SERVER + '__*)'] : []),
        ...(t.model ? ['--model', t.model] : []),
        ...(t.effort ? ['--reasoning-effort', t.effort] : []),
        ...(t.schema ? ['--json-schema', t.schema] : [])
      ]
    });
  } finally {
    if (login) rmSync(login, { recursive: true, force: true });
  }
}

// Some headless installs have no plan leader. Leave the meter empty in that case.
export async function refreshGrokPlanUsage(agent: AgentChoice) {
  if (agent.cli !== 'grok' || isSandboxed()) return;
  const home = readHome();
  const profile = home && (agent.profileDir ?? join(home, '.grok'));
  if (!profile || !grokProfile(profile, home)) return;
  const plan = observePlan(agent);
  const at = plan.begin();
  if (at === undefined) return;
  const result = await run('grok', ['usage', '--json'], {
    env: agentEnv(agent, await pathList()),
    timeoutMs: 10000,
    maxBuffer: 256 * 1024
  }).catch(() => null);
  if (result?.ok) plan.grok(parseObject(result.stdout), at);
}
