import { join } from 'node:path';
import { readHome } from '../homes.ts';
import { grokProfile } from '../agent-env.ts';
import { createInterface } from 'node:readline';
import type { AgentChoice } from '@uuli/contract';
import { runCli } from './run.ts';
import { providerTemp, releaseProviderTemp } from './provider-temp.ts';
import { metadata, nativeModels, rememberModels, type Catalog } from './model-catalog.ts';
import type { DriverHost } from './chat-driver.ts';
import {
  registration,
  verifyLaunch,
  agentSignal,
  cacheAcpModels,
  sessionFolder,
  type AcpConnection
} from './acp/registry.ts';
import { probe } from './acp/connect.ts';
import { windowsBridge } from './acp/windows.ts';

async function codex({ start, signal }: DriverHost) {
  const child = start();
  const send = (frame: object) => child.stdin.write(JSON.stringify(frame) + '\n');
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  let id = 0;
  const models: unknown[] = [];
  try {
    send({
      id,
      method: 'initialize',
      params: {
        clientInfo: { name: 'uuli', version: '1.0.0' },
        capabilities: { experimentalApi: true }
      }
    });
    for await (const line of lines) {
      if (signal.aborted || line.length > 1024 * 1024) return;
      const frame = JSON.parse(line);
      if (frame.method || frame.id !== id) continue;
      if (frame.error || !frame.result) return;
      if (id === 0) send({ method: 'initialized' });
      else {
        if (!Array.isArray(frame.result.data)) return;
        models.push(...frame.result.data.slice(0, 100));
        if (!frame.result.nextCursor || models.length >= 100 || id >= 5)
          return nativeModels('codex', models);
      }
      send({
        id: ++id,
        method: 'model/list',
        params: { limit: 100, includeHidden: false, cursor: frame.result.nextCursor ?? null }
      });
    }
  } finally {
    lines.close();
    child.stdin.end();
  }
}

async function claude(
  { executable, env, start, signal, verifyClaude, windowsLoginCurrent }: DriverHost,
  cwd: string
) {
  if (!executable || env.CLAUDE_CODE_OAUTH_TOKEN || signal.aborted) return;
  const { query } = await import('@anthropic-ai/claude-agent-sdk');
  if (signal.aborted) return;
  const abortController = new AbortController();
  const stop = () => abortController.abort();
  signal.addEventListener('abort', stop, { once: true });
  async function* empty(): AsyncGenerator<never> {
    if (!abortController.signal.aborted)
      await new Promise<void>((resolve) =>
        abortController.signal.addEventListener('abort', () => resolve(), { once: true })
      );
  }
  try {
    const stream = query({
      prompt: empty(),
      options: {
        cwd,
        env,
        abortController,
        pathToClaudeCodeExecutable: executable,
        spawnClaudeCodeProcess: ({ args }) => start(args),
        persistSession: false,
        settingSources: [],
        strictMcpConfig: true,
        tools: [],
        allowedTools: [],
        systemPrompt: ''
      }
    });
    try {
      if (verifyClaude && !(await verifyClaude((await stream.accountInfo()).email, signal))) return;
      if (signal.aborted || (windowsLoginCurrent && !windowsLoginCurrent())) return;
      return nativeModels('claude', await stream.supportedModels());
    } finally {
      stream.close();
    }
  } finally {
    stop();
    signal.removeEventListener('abort', stop);
  }
}

export async function refreshNative(agent: AgentChoice) {
  const data = await metadata(agent, async (signal) => {
    if (agent.cli !== 'claude' && agent.cli !== 'codex') return;
    const cwd = providerTemp();
    let found: Catalog | undefined;
    try {
      const out = await runCli({
        cli: agent.cli,
        agent,
        cwd,
        signal,
        input: '',
        ms: 10000,
        args:
          agent.cli === 'claude'
            ? ['-p']
            : [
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
        driver: async (host) => {
          found = agent.cli === 'claude' ? await claude(host, cwd) : await codex(host);
          return !!found?.models.length;
        }
      });
      return out.code === 0 && found?.models.length ? found : undefined;
    } finally {
      releaseProviderTemp(cwd);
    }
  });
  if (!data) return false;
  await rememberModels(agent, data);
  return true;
}

export async function refreshGrok(agent: AgentChoice) {
  const home = readHome();
  const profile = home && (agent.profileDir ?? join(home, '.grok'));
  if (!home || !profile || !grokProfile(profile, home)) return false;
  return !!(await metadata(agent, async (signal) => {
    const cwd = providerTemp();
    try {
      const out = await runCli({
        cli: 'grok',
        agent,
        signal,
        cwd,
        input: '',
        args: ['models', '--leader-socket', join(profile, 'leader.sock')],
        ms: 10000
      });
      return out.code === 0;
    } finally {
      releaseProviderTemp(cwd);
    }
  }));
}

export async function refreshAcp(agent: AgentChoice) {
  const entry = await registration(agent.profileDir);
  if (!entry) return false;
  const details = await metadata(agent, async (signal) => {
    const stop = AbortSignal.any([signal, agentSignal(entry.id)]);
    await verifyLaunch(entry);
    if (stop.aborted) return;
    const cwd = providerTemp();
    let bridge: Awaited<ReturnType<typeof windowsBridge>> | undefined;
    let info: AcpConnection | undefined;
    try {
      if (process.platform === 'win32') bridge = await windowsBridge(cwd, stop);
      const result = await runCli({
        cli: 'acp',
        agent,
        acp: entry,
        acpBridge: bridge,
        signal: stop,
        cwd,
        ms: 10000,
        args: [],
        input: '',
        driver: probe(sessionFolder(entry, cwd), (data) => (info = data), bridge)
      });
      return !stop.aborted && result.code === 0 ? info : undefined;
    } finally {
      bridge?.close();
      releaseProviderTemp(cwd);
    }
  });
  if (!details) return false;
  await cacheAcpModels(entry, details);
  return true;
}
