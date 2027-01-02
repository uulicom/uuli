import { mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentChoice } from '@uuli/contract';
import type { CliRunner } from './run.ts';
import { defaultProfileDir } from '@uuli/funnel';
import { ownProfileDir } from '../agent-env.ts';
import { readHome, NO_HOME } from '../homes.ts';
import { providerTemp, releaseProviderTemp } from './provider-temp.ts';

export function alternateAgyProfile(agent: AgentChoice) {
  return (
    agent.cli === 'agy' &&
    !!agent.profileDir &&
    agent.profileDir !== defaultProfileDir(readHome() ?? NO_HOME, 'agy')
  );
}

// agy uses the same HOME for its login and for native shell commands.
export const AGY_NATIVE_NOTICE =
  'Native commands require the default Antigravity login. Uuli will use managed tools with this login.';

export function profileHome(agent: AgentChoice, root: string): Record<string, string> {
  const dir = agent.profileDir;
  if (!dir || !alternateAgyProfile(agent)) return {};
  if (!ownProfileDir(dir)) throw Error('Invalid Antigravity profile.');
  const home = join(root, 'profile');
  mkdirSync(join(home, '.gemini'), { recursive: true, mode: 0o700 });
  symlinkSync(dir, join(home, '.gemini', 'antigravity-cli'), 'dir');
  return {
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_CACHE_HOME: join(home, '.cache')
  };
}

// The help check and legacy CLI own their home for one invocation.
// Keep the pool key stable by setting ACP's HOME only when starting a child.
export function agyProfileRunner(agent: AgentChoice, runCli: CliRunner): CliRunner {
  if (!alternateAgyProfile(agent)) return runCli;
  return async (request) => {
    if (request.driver) return runCli(request);
    const root = providerTemp();
    try {
      const env = profileHome(agent, root);
      return await runCli({ ...request, env: { ...request.env, ...env } });
    } finally {
      releaseProviderTemp(root);
    }
  };
}

// Allocate only on a pool miss. The front owns both directories until the child closes.
export function startAgyFront<T extends { once(event: 'close', listener: () => void): unknown }>(
  agent: AgentChoice,
  env: NodeJS.ProcessEnv,
  start: (cwd: string, env: NodeJS.ProcessEnv) => T
): T {
  const root = providerTemp();
  try {
    const cwd = join(root, 'work');
    mkdirSync(cwd, { mode: 0o700 });
    const child = start(cwd, { ...env, ...profileHome(agent, root) });
    child.once('close', () => releaseProviderTemp(root));
    return child;
  } catch (error) {
    releaseProviderTemp(root);
    throw error;
  }
}
