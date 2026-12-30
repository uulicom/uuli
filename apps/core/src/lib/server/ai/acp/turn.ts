import type { AgyTurn } from '../antigravity.ts';
import type { CliRunner } from '../run.ts';
import { sessionOf, type Session } from '../../live/session.ts';
import { acpDriver } from './acp-driver.ts';
import { windowsBridge } from './windows.ts';
import { posixStdioBridge, type AnyAcpBridge } from './stdio-bridge.ts';
import { providerTemp, releaseProviderTemp } from '../provider-temp.ts';
import type { Fields } from '../../diagnostic-events.ts';
import {
  AcpBinaryChangedError,
  acpCategory,
  registration,
  agentSignal,
  managedTools,
  sessionFolder,
  verifyLaunch
} from './registry.ts';

export async function registeredTurn(
  t: AgyTurn & { acpChatReply?: boolean },
  run: CliRunner,
  session?: Session | null,
  worker = false,
  progress?: (
    agent: Fields<'acp.failure'>['agent'],
    reason: Fields<'acp.failure'>['reason'],
    meta?: { phase: 'turn'; transport: 'http' | 'stdio' | 'none' }
  ) => void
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
  const transport: 'http' | 'stdio' | 'none' =
    process.platform === 'win32'
      ? entry.connection.stdio
        ? 'stdio'
        : 'none'
      : entry.connection.http
        ? 'http'
        : entry.connection.stdio
          ? 'stdio'
          : 'none';
  const stage = (reason: Fields<'acp.failure'>['reason']) =>
    progress?.(acpCategory(entry), reason, { phase: 'turn', transport });
  stage('verify');
  try {
    await verifyLaunch(entry);
  } catch (error) {
    if (error instanceof AcpBinaryChangedError) stage('binary_changed');
    throw error;
  }
  stage('start');
  const current = () =>
    !signal.aborted &&
    (!session ||
      (sessionOf(session.chat)?.id === session.id &&
        sessionOf(session.chat)?.folder === session.folder));
  if (!current()) throw Error('Session ended.');
  const context = {
    ...t,
    acpChatReply: t.acpChatReply && !worker && !t.guest,
    signal,
    cwd: sessionFolder(entry, t.cwd, session?.worktree ? session.folder : undefined),
    live: managedTools(entry.connection) ? t.live : undefined
  };
  const needsWindowsBridge = process.platform === 'win32';
  const needsPosixStdio =
    !needsWindowsBridge &&
    !!context.live &&
    !entry.connection.http &&
    entry.connection.stdio === true;
  const scratch = needsWindowsBridge || needsPosixStdio ? providerTemp() : undefined;
  let bridge: AnyAcpBridge | undefined;
  try {
    if (scratch) {
      const dispatch = async (request: Request) => {
        const { handleLocalMcp } = await import('../../live/server.ts');
        if (!current() || request.signal.aborted) throw Error('Session ended.');
        return handleLocalMcp(request);
      };
      bridge = needsWindowsBridge
        ? await windowsBridge(scratch, signal, context.live, dispatch)
        : await posixStdioBridge(scratch, signal, context.live, dispatch);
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
      driver: acpDriver(context, t.model, undefined, current, bridge, stage),
      onLine: t.onLine,
      turnTime: t.turnTime
    });
  } finally {
    bridge?.close();
    if (scratch) releaseProviderTemp(scratch);
  }
}
