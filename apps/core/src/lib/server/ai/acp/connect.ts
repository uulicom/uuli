import { randomUUID } from 'node:crypto';
import { memory } from '@uuli/memory';
import type { AccessChoice } from '@uuli/contract';
import { record } from '../../diagnostics.ts';
import { recorded } from '../ledger.ts';
import { openGate } from '../../gate/index.ts';
import { sharingSignal } from '../../mcp-grants.ts';
import { runCli } from '../run.ts';
import { providerTemp, releaseProviderTemp } from '../provider-temp.ts';
import { windowsBridge, type WindowsBridge } from './windows.ts';
import { Front, initialize, obj, str } from './acp-protocol.ts';
import type { ChatDriver } from '../chat-driver.ts';
import {
  acpCategory,
  asAgent,
  capabilities,
  enabled,
  pinLaunch,
  registration,
  saveRegistration,
  sessionFolder,
  verifyLaunch,
  type AcpSpec,
  type AcpLaunch,
  type AcpConnection
} from './registry.ts';

export type ConnectionIssue =
  'review' | 'private' | 'verify' | 'start' | 'initialize' | 'session' | 'auth' | 'save';
export class ConnectionFailure extends Error {
  readonly issue: ConnectionIssue;
  constructor(issue: ConnectionIssue) {
    super('ACP connection failed.');
    this.issue = issue;
  }
}

export function probe(
  cwd: string,
  receive: (info: AcpConnection) => void,
  bridge?: WindowsBridge,
  stage?: (issue: ConnectionIssue) => void
): ChatDriver {
  return async (host) => {
    if (host.signal.aborted) return false;
    const front = new Front(host);
    const stop = () => front.stop();
    host.signal.addEventListener('abort', stop, { once: true });
    stage?.('initialize');
    front.message = (frame) => {
      // ACP reserves -32000 for authentication required. Never surface
      // provider text or respond to error frames as if they were requests.
      if (frame.error) {
        if (obj(frame.error).code === -32000) stage?.('auth');
        return;
      }
      if ('id' in frame)
        front.send({
          id: frame.id,
          error: { code: -32601, message: 'No tools during a connection test' }
        });
    };
    try {
      const info = await initialize(front);
      if (!front.capabilities || host.signal.aborted) return false;
      stage?.('session');
      const session = await front.request('session/new', {
        cwd: bridge?.cwd ?? cwd,
        mcpServers: bridge ? [bridge.server] : []
      });
      if (!str(session.sessionId) || host.signal.aborted) return false;
      const detected = capabilities(info, front.capabilities, session);
      receive(bridge ? { ...detected, http: false, stdio: bridge.session.ready } : detected);
      return true;
    } catch {
      return false;
    } finally {
      host.signal.removeEventListener('abort', stop);
      front.stop();
    }
  };
}

const reviews = new Map<string, { program: AcpLaunch; until: number; id?: string }>();
export async function prepare(input: AcpSpec | string) {
  if (!enabled()) throw Error();
  const existing = typeof input === 'string' ? await registration(input) : undefined;
  if (typeof input === 'string' && !existing) throw Error();
  const program = existing ?? (await pinLaunch(input as AcpSpec));
  if (existing) await verifyLaunch(existing);
  for (const [id, r] of reviews) if (r.until < Date.now()) reviews.delete(id);
  if (reviews.size >= 32) throw Error();
  const token = randomUUID();
  reviews.set(token, { program, until: Date.now() + 120000, id: existing?.id });
  const { name, binary, args, badge, preset } = program;
  const runtime = /\.[cm]?js$/.test(binary) ? process.execPath : undefined;
  return { token, name, binary, args, badge, preset, runtime };
}

export async function connect(token: string, signal: AbortSignal) {
  const review = reviews.get(token);
  reviews.delete(token);
  if (!enabled() || !review || review.until < Date.now()) throw new ConnectionFailure('review');
  const { program, id } = review;
  if (id && !(await registration(id))) throw Error();
  const permitted = async () =>
    !(await (await memory()).getSetting<AccessChoice>('access'))?.privateMode;
  const stop = AbortSignal.any([signal, sharingSignal()]);
  if (!(await permitted())) throw new ConnectionFailure('private');
  if (stop.aborted) throw Error();
  const start = performance.now();
  try {
    await testAndSave(program, id, stop, permitted);
  } catch (error) {
    if (
      error instanceof ConnectionFailure &&
      error.issue !== 'private' &&
      error.issue !== 'review' &&
      !stop.aborted
    )
      record(
        'acp.failure',
        {
          agent: acpCategory(program),
          reason: error.issue,
          ms: Math.round(performance.now() - start)
        },
        'error'
      );
    throw error;
  }
}

async function testAndSave(
  program: AcpLaunch,
  id: string | undefined,
  stop: AbortSignal,
  permitted: () => Promise<boolean>
) {
  let issue: ConnectionIssue = 'verify';
  const gate = await openGate('provider-login');
  const result = await recorded(
    { gate, to: 'login:acp', profile: null, model: null, tools: false, bytes: 0, pieces: 0 },
    async () => {
      await verifyLaunch(program);
      issue = 'start';
      const cwd = providerTemp();
      let details: AcpConnection | undefined;
      let bridge: WindowsBridge | undefined;
      try {
        if (process.platform === 'win32') bridge = await windowsBridge(cwd, stop);
        const out = await runCli({
          cli: 'acp',
          agent: asAgent(id ?? 'probe'),
          cwd,
          args: [],
          input: '',
          ms: 25_000,
          signal: stop,
          acp: program,
          acpBridge: bridge,
          driver: probe(
            sessionFolder(program, cwd),
            (info) => (details = info),
            bridge,
            (step) => {
              issue = step;
            }
          )
        });
        return { ok: out.code === 0 && !!details, tokens: null, details };
      } finally {
        bridge?.close();
        releaseProviderTemp(cwd);
      }
    }
  ).catch(() => {
    throw new ConnectionFailure(issue);
  });
  if (!result.ledgerId || stop.aborted) throw Error();
  if (!(await permitted())) throw new ConnectionFailure('private');
  if (!result.out.ok || !result.out.details) throw new ConnectionFailure(issue);
  const details = result.out.details;
  if (id) {
    const mem = await memory();
    await mem.db.query(
      "update settings set value=jsonb_set(value,'{connection}',$1::jsonb) where key=$2",
      [JSON.stringify(details), 'acp-profile:' + id]
    );
  } else
    await saveRegistration(program, details).catch(() => {
      throw new ConnectionFailure('save');
    });
}
