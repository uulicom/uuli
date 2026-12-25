// Only the installed native executable and the default, local sign-in can
// use a Windows spare. Other installations retain account-only preparation.
import { lstatSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { win32 } from 'node:path';
import type {
  McpHttpServerConfig,
  McpSdkServerConfigWithInstance
} from '@anthropic-ai/claude-agent-sdk';
import { desktopDev } from '../homes.ts';
import { LIVE_SERVER_MS } from '../agent-tools.ts';

export function windowsPaths(home: string, executable: string, helper?: string) {
  if (
    !/^[a-z]:\\/i.test(home) ||
    !helper ||
    !/^[a-z]:\\.*\.exe$/i.test(helper) ||
    win32.join(home, '.local', 'bin', 'claude.exe').toLowerCase() !== executable.toLowerCase()
  )
    return;
  const profile = win32.join(home, '.claude');
  return { helper, profile, login: win32.join(profile, '.credentials.json') };
}

function identity(path: string) {
  const info = lstatSync(path, { bigint: true });
  if (
    !info.isFile() ||
    info.nlink !== 1n ||
    realpathSync(path).toLowerCase() !== path.toLowerCase()
  )
    throw Error('Unsupported Claude login.');
  return [info.dev, info.ino, info.size, info.mtimeNs].join(':');
}

export function windowsSpareAvailable(
  env: NodeJS.ProcessEnv = process.env,
  production = import.meta.env?.PROD
) {
  return desktopDev(env) && env.VITE_UULI_DESKTOP_DEV === 'daily' && production !== true;
}

export function windowsClaude(executable: string, cwd: string, env: NodeJS.ProcessEnv) {
  if (!windowsSpareAvailable()) return;
  const home = homedir();
  const paths = windowsPaths(home, executable, process.env.UULI_PROJECT_HELPER);
  if (!paths) return;
  try {
    const expected = identity(paths.login);
    const current = () => {
      try {
        return identity(paths.login) === expected;
      } catch {
        return false;
      }
    };
    Object.assign(env, {
      VITE_UULI_DESKTOP_DEV: 'daily',
      HOME: cwd,
      USERPROFILE: cwd,
      TMP: cwd,
      TEMP: cwd,
      APPDATA: cwd,
      LOCALAPPDATA: cwd,
      CLAUDE_CODE_TMPDIR: cwd,
      CLAUDE_CONFIG_DIR: paths.profile,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1'
    });
    return { file: paths.helper, prefix: ['--uuli-project-box', '--claude', home], current };
  } catch {
    return;
  }
}

// AppContainers cannot connect back to Uuli. Keep the turn token inside Core
// and send only tools/list and tools/call through the existing request gate.
export async function windowsLiveServer(
  config: McpHttpServerConfig,
  signal: AbortSignal
): Promise<McpSdkServerConfigWithInstance> {
  const authorization = config.headers?.Authorization ?? '';
  if (
    !authorization?.startsWith('Bearer ') ||
    !/^http:\/\/127\.0\.0\.1:\d+\/mcp\/local$/.test(config.url)
  )
    throw Error('Invalid turn server.');
  const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js');
  const {
    ListToolsRequestSchema,
    ListToolsResultSchema,
    CallToolRequestSchema,
    CallToolResultSchema
  } = await import('@modelcontextprotocol/sdk/types.js');
  const { handleLocalMcp } = await import('../live/server.ts');
  const instance = new McpServer(
    { name: 'uuli-local', version: '1' },
    { capabilities: { tools: {} } }
  );
  let id = 0;
  async function request(message: unknown, active: AbortSignal) {
    const stop = AbortSignal.any([signal, active]);
    stop.throwIfAborted();
    const response = await handleLocalMcp(
      new Request(config.url, {
        method: 'POST',
        signal: stop,
        headers: {
          authorization,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream'
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++id, ...(message as object) })
      })
    );
    if (!response.ok) throw Error('Turn unavailable.');
    return (await response.json()).result;
  }
  instance.server.setRequestHandler(ListToolsRequestSchema, async (msg, extra) =>
    ListToolsResultSchema.parse(await request(msg, extra.signal))
  );
  instance.server.setRequestHandler(CallToolRequestSchema, async (msg, extra) =>
    CallToolResultSchema.parse(await request(msg, extra.signal))
  );
  return { type: 'sdk', name: 'uuli-local', instance, timeout: LIVE_SERVER_MS };
}
