import { error, json } from '@sveltejs/kit';
import type { AgentChoice } from '@uuli/contract';
import { isSandboxed, os, pathList, spawnTool, type Os } from '@uuli/platform';
import { mcpToken, TOKEN_ACCOUNT, TOKEN_SERVICE } from '#lib/server/mcp.ts';
import { agentEnv, ForeignProfileError, ownProfileDir } from '#lib/server/agent-env.ts';
import { uuliKeyInFile } from '#lib/server/agent-tools.ts';

type ConnectRunner = (
  cmd: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  input?: string
) => Promise<{ ok: boolean; out: string }>;

let standIn: ConnectRunner | null = null;

/** For tests: every `claude mcp` and `codex mcp` command goes to `runner`. `null` takes it away. */
export function _useConnectRunner(runner: ConnectRunner | null): void {
  standIn = runner;
}

/** A 400 before any AI app starts, for a config folder that is not this login's own. */
function refuseForeign(agent: AgentChoice): void {
  if (agent.profileDir && !ownProfileDir(agent.profileDir))
    error(400, new ForeignProfileError().message);
}

/** In a sandbox with no stand-in this throws, so no test or hand check changes a real AI app's setup. */
function run(cmd: string, args: string[], env: NodeJS.ProcessEnv, input?: string) {
  if (standIn) return standIn(cmd, args, env, input);
  if (isSandboxed()) throw new Error('No AI app setup in a sandbox: call _useConnectRunner first');
  return new Promise<{ ok: boolean; out: string }>((resolve) => {
    const child = spawnTool(cmd, args, { env, timeout: 20_000 });
    let out = '';
    let err = '';
    child.stdout?.on('data', (d) => (out += d));
    child.stderr?.on('data', (d) => (err += d));
    // A missing CLI fires `error` and may never close; the first answer wins.
    child.on('error', () => resolve({ ok: false, out: `${out}${err}`.trim() }));
    child.on('close', (code) => resolve({ ok: code === 0, out: `${out}${err}`.trim() }));
    if (input !== undefined) child.stdin?.end(input);
  });
}

/**
 * What Claude runs on the Mac for each connection to get Uuli's header: it reads the token from
 * the login Keychain, so the token is never in Claude's settings file, its argv or this route's.
 */
const HEADERS_HELPER = `printf '{"Authorization":"Bearer %s"}' "$(/usr/bin/security find-generic-password -s ${TOKEN_SERVICE} -a ${TOKEN_ACCOUNT} -w)"`;

/**
 * How Connect adds Uuli to Claude Code on this system. On the Mac, the JSON goes in on stdin with
 * a helper that reads the token from the Keychain, so the token is in no file, argv or stdin. On
 * Windows the helper cannot run (`printf` and `security` are Mac tools), so Claude gets the token
 * itself in a header and keeps it in its settings file: a known gap until a helper reads
 * Credential Manager.
 */
export function _claudeAddArgs(
  system: Os,
  url: string,
  token: string
): { args: string[]; input?: string } {
  if (system === 'win32')
    return {
      args: [
        'mcp',
        'add',
        '--scope',
        'user',
        '--transport',
        'http',
        'uuli',
        url,
        '--header',
        `Authorization: Bearer ${token}`
      ]
    };
  return {
    args: ['mcp', 'add-json', '--scope', 'user', 'uuli', '-'],
    input: JSON.stringify({ type: 'http', url, headersHelper: HEADERS_HELPER })
  };
}

/**
 * Whether Uuli is already in this agent's MCP list, and whether a Claude login's settings file
 * still holds Uuli's key from before it moved to the Keychain (Connect again takes it out).
 */
export async function GET({ url }) {
  const agent: AgentChoice = {
    cli: url.searchParams.get('cli') === 'codex' ? 'codex' : 'claude',
    profileDir: url.searchParams.get('profile') || undefined
  };
  refuseForeign(agent);
  const env = agentEnv(agent, await pathList());
  const r = await run(agent.cli, ['mcp', 'list'], env);
  return json({ connected: /\buuli\b/.test(r.out), keyInFile: uuliKeyInFile(agent) });
}

/**
 * The Connect button: adds Uuli's MCP server to the user's AI, at user scope. Claude gets what
 * `_claudeAddArgs` gives for this system; Codex reads it from an environment variable.
 * The click is the user's approval for this one change.
 */
export async function POST({ request, url }) {
  const asked = (await request.json()) as Record<string, unknown> | null;
  const cli = asked?.cli;
  const dir = asked?.profileDir;
  if ((cli !== 'claude' && cli !== 'codex') || (dir !== undefined && typeof dir !== 'string'))
    error(400, 'agent: not { cli, profileDir }');
  const agent: AgentChoice = { cli, profileDir: dir || undefined };
  refuseForeign(agent);
  const env = agentEnv(agent, await pathList());
  const endpoint = `${url.origin}/mcp`;
  // Made or moved into the system's keychain now, so the helper finds it on Claude's first
  // connection.
  const token = await mcpToken();
  if (agent.cli === 'claude') {
    await run('claude', ['mcp', 'remove', '--scope', 'user', 'uuli'], env);
    const add = _claudeAddArgs(os, endpoint, token);
    const r = await run('claude', add.args, env, add.input);
    return json({
      ok: r.ok,
      message: r.ok ? 'Uuli is connected to Claude Code.' : r.out.slice(0, 400)
    });
  }
  env.UULI_MCP_TOKEN = token;
  await run('codex', ['mcp', 'remove', 'uuli'], env);
  const r = await run(
    'codex',
    ['mcp', 'add', 'uuli', '--url', endpoint, '--bearer-token-env-var', 'UULI_MCP_TOKEN'],
    env
  );
  return json({
    ok: r.ok,
    message: r.ok
      ? 'Uuli is connected to Codex. Codex reads the token from UULI_MCP_TOKEN in its environment.'
      : r.out.slice(0, 400)
  });
}
