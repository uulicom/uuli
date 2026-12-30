import { randomUUID } from 'node:crypto';
import { memory } from '@uuli/memory';
import type { AccessChoice } from '@uuli/contract';
import type { Fields } from '../../diagnostic-events.ts';
import { record } from '../../diagnostics.ts';
import { recorded } from '../ledger.ts';
import { openGate } from '../../gate/index.ts';
import { sharingSignal } from '../../mcp-grants.ts';
import { runCli } from '../run.ts';
import { providerTemp, releaseProviderTemp } from '../provider-temp.ts';
import { windowsBridge } from './windows.ts';
import {
  httpProbeServer,
  isWindowsBridge,
  posixStdioBridge,
  type AnyAcpBridge,
  type HttpProbe
} from './stdio-bridge.ts';
import { Front, initialize, isAuthError, obj, str } from './acp-protocol.ts';
import type { ChatDriver } from '../chat-driver.ts';
import {
  acpCategory,
  asAgent,
  capabilities,
  enabled,
  pinLaunch,
  registration,
  repinLaunch,
  saveRegistration,
  sessionFolder,
  updateRegistration,
  verifyLaunch,
  type AcpSpec,
  type AcpLaunch,
  type AcpConnection
} from './registry.ts';

export type ConnectionIssue =
  'review' | 'private' | 'verify' | 'start' | 'initialize' | 'session' | 'auth' | 'save';

export type DoctorStepId = 'verify' | 'start' | 'initialize' | 'session' | 'tools';
export type DoctorStepStatus = 'ok' | 'warn' | 'failed' | 'skipped';
export interface DoctorStep {
  id: DoctorStepId;
  status: DoctorStepStatus;
}
export interface ConnectReport {
  ok: boolean;
  issue?: ConnectionIssue;
  agent: Fields<'acp.failure'>['agent'];
  platform: NodeJS.Platform;
  preset?: AcpSpec['preset'];
  version: string;
  transport: 'http' | 'stdio' | 'none';
  httpVerified: boolean;
  images: boolean;
  modelCount: number;
  startupNoise: boolean;
  updated: boolean;
  ms: number;
  steps: DoctorStep[];
}

export function buildDoctorSteps(
  ok: boolean,
  issue: ConnectionIssue | undefined,
  transport: 'http' | 'stdio' | 'none',
  httpVerified: boolean
): DoctorStep[] {
  if (ok) {
    return [
      { id: 'verify', status: 'ok' },
      { id: 'start', status: 'ok' },
      { id: 'initialize', status: 'ok' },
      { id: 'session', status: 'ok' },
      {
        id: 'tools',
        status: transport === 'stdio' || (transport === 'http' && httpVerified) ? 'ok' : 'warn'
      }
    ];
  }
  const failStage: DoctorStepId | null =
    issue === 'verify'
      ? 'verify'
      : issue === 'start'
        ? 'start'
        : issue === 'initialize'
          ? 'initialize'
          : issue === 'session' || issue === 'auth'
            ? 'session'
            : null;
  const order: DoctorStepId[] = ['verify', 'start', 'initialize', 'session', 'tools'];
  if (!failStage) {
    return order.map((id) => ({ id, status: issue === 'save' ? 'ok' : 'skipped' }));
  }
  const idx = order.indexOf(failStage);
  return order.map((id, i) => ({
    id,
    status: i < idx ? 'ok' : i === idx ? 'failed' : 'skipped'
  }));
}

export class ConnectionFailure extends Error {
  readonly issue: ConnectionIssue;
  readonly report?: ConnectReport;
  constructor(issue: ConnectionIssue, report?: ConnectReport) {
    super('ACP connection failed.');
    this.issue = issue;
    this.report = report;
  }
}

export function probe(
  cwd: string,
  receive: (info: AcpConnection) => void,
  bridge?: AnyAcpBridge,
  stage?: (issue: ConnectionIssue) => void,
  httpProbe?: HttpProbe,
  onNoise?: () => void
): ChatDriver {
  return async (host) => {
    if (host.signal.aborted) return false;
    const front = new Front(host);
    const stop = () => front.stop();
    host.signal.addEventListener('abort', stop, { once: true });
    stage?.('initialize');
    front.message = (frame) => {
      // Classify authentication errors without surfacing provider text or replying to error frames.
      if (frame.error) {
        if (isAuthError(frame.error)) stage?.('auth');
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
      if (front.sawStartupNoise) onNoise?.();
      if (!front.capabilities || host.signal.aborted) return false;
      const winBridge = isWindowsBridge(bridge);
      const advertisesHttp = !winBridge && obj(front.capabilities.mcpCapabilities).http === true;
      const useStdio = !!bridge && (winBridge || !advertisesHttp);
      const mcpServers = useStdio
        ? [bridge.server]
        : advertisesHttp && httpProbe
          ? [httpProbe.server]
          : [];
      stage?.('session');
      const session = await front.request('session/new', {
        cwd: winBridge ? bridge.cwd : cwd,
        mcpServers
      });
      if (!str(session.sessionId) || host.signal.aborted) return false;
      const detected = capabilities(info, front.capabilities, session);
      if (winBridge) receive({ ...detected, http: false, stdio: bridge.session.ready });
      else if (useStdio) receive({ ...detected, http: false, stdio: bridge.session.ready });
      else if (advertisesHttp && httpProbe)
        receive({ ...detected, http: true, httpVerified: httpProbe.ready });
      else receive(detected);
      return true;
    } catch {
      if (front.sawStartupNoise) onNoise?.();
      return false;
    } finally {
      host.signal.removeEventListener('abort', stop);
      front.stop();
    }
  };
}

const reviews = new Map<
  string,
  { program: AcpLaunch; until: number; id?: string; changed: boolean }
>();
export async function prepare(input: AcpSpec | string) {
  if (!enabled()) throw Error();
  const existing = typeof input === 'string' ? await registration(input) : undefined;
  if (typeof input === 'string' && !existing) throw Error();
  const repinned = existing ? await repinLaunch(existing) : undefined;
  const program = repinned ? repinned.program : await pinLaunch(input as AcpSpec);
  for (const [id, r] of reviews) if (r.until < Date.now()) reviews.delete(id);
  if (reviews.size >= 32) throw Error();
  const token = randomUUID();
  const changed = repinned?.changed ?? false;
  reviews.set(token, { program, until: Date.now() + 120000, id: existing?.id, changed });
  const { name, binary, args, badge, preset } = program;
  const runtime = /\.[cm]?js$/.test(binary) ? process.execPath : undefined;
  return { token, name, binary, args, badge, preset, runtime, changed };
}

export async function connect(token: string, signal: AbortSignal): Promise<ConnectReport> {
  const review = reviews.get(token);
  reviews.delete(token);
  if (!enabled() || !review || review.until < Date.now()) throw new ConnectionFailure('review');
  const { program, id, changed } = review;
  if (id && !(await registration(id))) throw Error();
  const permitted = async () =>
    !(await (await memory()).getSetting<AccessChoice>('access'))?.privateMode;
  const stop = AbortSignal.any([signal, sharingSignal()]);
  if (!(await permitted())) throw new ConnectionFailure('private');
  if (stop.aborted) throw Error();
  const start = performance.now();
  const agent = acpCategory(program);
  let startupNoise = false;
  try {
    const details = await testAndSave(program, id, stop, permitted, () => {
      startupNoise = true;
    });
    const ms = Math.round(performance.now() - start);
    const transport: 'http' | 'stdio' | 'none' =
      process.platform === 'win32'
        ? details.stdio
          ? 'stdio'
          : 'none'
        : details.http
          ? 'http'
          : details.stdio
            ? 'stdio'
            : 'none';
    const httpVerified = details.httpVerified === true;
    record('acp.connect', {
      agent,
      transport,
      httpVerified,
      images: details.images,
      modelCount: details.models.length,
      updated: changed,
      startupNoise,
      ms
    });
    return {
      ok: true,
      agent,
      platform: process.platform,
      preset: program.preset,
      version: details.version,
      transport,
      httpVerified,
      images: details.images,
      modelCount: details.models.length,
      startupNoise,
      updated: changed,
      ms,
      steps: buildDoctorSteps(true, undefined, transport, httpVerified)
    };
  } catch (error) {
    if (error instanceof ConnectionFailure) {
      const ms = Math.round(performance.now() - start);
      const report: ConnectReport = {
        ok: false,
        issue: error.issue,
        agent,
        platform: process.platform,
        preset: program.preset,
        version: '',
        transport: 'none',
        httpVerified: false,
        images: false,
        modelCount: 0,
        startupNoise,
        updated: changed,
        ms,
        steps: buildDoctorSteps(false, error.issue, 'none', false)
      };
      if (error.issue !== 'private' && error.issue !== 'review' && !stop.aborted)
        record(
          'acp.failure',
          {
            agent,
            reason: error.issue,
            phase: 'connect',
            transport: 'none',
            startupNoise,
            ms
          },
          'error'
        );
      throw new ConnectionFailure(error.issue, report);
    }
    throw error;
  }
}

async function testAndSave(
  program: AcpLaunch,
  id: string | undefined,
  stop: AbortSignal,
  permitted: () => Promise<boolean>,
  onNoise: () => void
): Promise<AcpConnection> {
  let issue: ConnectionIssue = 'verify';
  const gate = await openGate('provider-login');
  const result = await recorded(
    { gate, to: 'login:acp', profile: null, model: null, tools: false, bytes: 0, pieces: 0 },
    async () => {
      await verifyLaunch(program);
      issue = 'start';
      const cwd = providerTemp();
      let details: AcpConnection | undefined;
      let bridge: AnyAcpBridge | undefined;
      let httpProbe: HttpProbe | undefined;
      try {
        if (process.platform === 'win32') bridge = await windowsBridge(cwd, stop);
        else {
          bridge = await posixStdioBridge(cwd, stop).catch(() => undefined);
          httpProbe = await httpProbeServer(stop).catch(() => undefined);
        }
        const out = await runCli({
          cli: 'acp',
          agent: asAgent(id ?? 'probe'),
          cwd,
          args: [],
          input: '',
          ms: 45_000,
          signal: stop,
          acp: program,
          acpBridge: bridge,
          driver: probe(
            sessionFolder(program, cwd),
            (info) => (details = info),
            bridge,
            (step) => {
              issue = step;
            },
            httpProbe,
            onNoise
          )
        });
        return { ok: out.code === 0 && !!details, tokens: null, details };
      } finally {
        httpProbe?.close();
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
    await updateRegistration(id, program, details).catch(() => {
      throw new ConnectionFailure('save');
    });
  } else
    await saveRegistration(program, details).catch(() => {
      throw new ConnectionFailure('save');
    });
  return details;
}
