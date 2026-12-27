import type { AgyTurn } from '../antigravity.ts';
import type { CliRunner } from '../run.ts';
import { sessionOf, type Session } from '../../live/session.ts';
import { acpDriver } from './acp-driver.ts';
import { windowsBridge, type WindowsBridge } from './windows.ts';
import { providerTemp, releaseProviderTemp } from '../provider-temp.ts';
import { registration, agentSignal, managedTools, verifyLaunch } from './registry.ts';

export async function registeredTurn(
  t: AgyTurn,
  run: CliRunner,
  session?: Session | null,
  worker = false
) {
  const id = t.agent.profileDir;
  if (t.agent.cli !== 'acp' || t.native || !id) throw Error('Unavailable ACP target');
  const lease = agentSignal(id);
  const entry = await registration(id);
  if (!entry || ((worker || t.guest) && (!managedTools(entry.connection) || !t.live)))
    throw Error('The worker needs Uuli tools.');
  if (t.pictures.length && !entry.connection.images) throw Error('No image capability');
  if (t.model && !entry.connection.models.includes(t.model)) throw Error('Unknown model');
  const signal = AbortSignal.any([lease, ...(t.signal ? [t.signal] : [])]);
  await verifyLaunch(entry);
  const current = () =>
    !signal.aborted &&
    (!session ||
      (sessionOf(session.chat)?.id === session.id &&
        sessionOf(session.chat)?.folder === session.folder));
  if (!current()) throw Error('Session ended.');
  const context = {
    ...t,
    signal,
    cwd: session?.worktree ? session.folder : t.cwd,
    live: managedTools(entry.connection) ? t.live : undefined
  };
  const scratch = process.platform === 'win32' ? providerTemp() : undefined;
  let bridge: WindowsBridge | undefined;
  try {
    if (scratch) {
      bridge = await windowsBridge(scratch, signal, context.live, async (request) => {
        const { handleLocalMcp } = await import('../../live/server.ts');
        if (!current() || request.signal.aborted) throw Error('Session ended.');
        return handleLocalMcp(request);
      });
    }
    return await run({
      cli: 'acp',
      agent: t.agent,
      cwd: scratch ?? t.cwd,
      args: [],
      input: '',
      ms: t.ms,
      signal,
      acp: entry,
      acpBridge: bridge,
      driver: acpDriver(context, t.model, undefined, current, bridge),
      onLine: t.onLine,
      turnTime: t.turnTime
    });
  } finally {
    bridge?.close();
    if (scratch) releaseProviderTemp(scratch);
  }
}
