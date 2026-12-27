import { randomUUID } from 'node:crypto';
import { release, totalmem, freemem } from 'node:os';
import { readFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { memoryEngine } from '@uuli/memory';
import { environment } from './diagnostic-environment.ts';
import { events, type Row } from './diagnostic-events.ts';
import { incidentSchema, summarySchema, type Incident } from './telemetry-wire.ts';
import type { Target } from './telemetry-release.ts';

export function metric(row: Row) {
  return (
    row.event === 'reveal.outcome' ||
    row.event === 'read.slow' ||
    row.event === 'ai.ended' ||
    (row.event === 'database.operation' && row.level === 'warn') ||
    (row.event === 'run.step' && 'step' in row.data && row.data.step === 'stall')
  );
}

async function distribution() {
  const os = await readFile('/etc/os-release', 'utf8').catch(() => '');
  const id = /^ID=["']?([a-z]+)["']?$/m.exec(os)?.[1];
  return id === 'ubuntu' ||
    id === 'fedora' ||
    id === 'debian' ||
    id === 'arch' ||
    id === 'opensuse' ||
    id === 'nixos'
    ? id
    : 'other';
}
export async function device(resources?: Row['data']): Promise<Incident['device']> {
  const platform =
    process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux';
  const env = environment();
  return {
    platform,
    arch: env.arch,
    osVersion: env.macOS ?? /^\d{1,5}(\.\d{1,5}){0,3}/.exec(release())?.[0] ?? '0',
    ...(platform === 'linux' ? { distro: await distribution() } : {}),
    memoryGB: Math.max(1, Math.round(totalmem() / 2 ** 30)),
    resources: events['app.resources'].safeParse(resources).data ?? {
      diskGB: 'unknown',
      pressure: 'unknown',
      rssMB: Math.round(process.memoryUsage.rss() / 2 ** 20),
      freeMemory:
        freemem() / totalmem() < 0.05 ? 'under5' : freemem() / totalmem() < 0.2 ? '5-20' : '20+'
    }
  };
}

function summary(primary: Row, rows: Row[]) {
  const same = rows.filter((r) => r.request === primary.request);
  const ai = same.find((r) => r.event === 'ai.ended');
  const start = same.find((r) => r.event === 'ai.started');
  const cli = same.find((r) => r.event === 'cli.version');
  const data: Record<string, unknown> = {};
  Object.assign(data, cli?.data, start?.data, ai?.data, primary.data);
  // Keep the underlying failure visible when chat.failed wins deduplication.
  const failure = same.find((r) => r.event === 'acp.failure');
  if (failure) {
    const acp = events['acp.failure'].parse(failure.data);
    return {
      primaryEvent: primary.event,
      provider: acp.agent,
      reason: acp.reason,
      durationMs: acp.ms
    };
  }
  const frame = primary.frames?.[0];
  const native =
    primary.event === 'app.crash' ? events['app.crash'].safeParse(primary.data).data : undefined;
  const nativeFrame =
    native?.hashedFile && native.line > 0 ? native.hashedFile + ':' + native.line : undefined;
  const result: Incident['summary'] = { primaryEvent: primary.event };
  for (const [key, value] of Object.entries({
    provider: 'provider' in data ? data.provider : undefined,
    model: 'model' in data ? data.model : undefined,
    reason: 'reason' in data ? data.reason : undefined,
    cliVersion: 'version' in data ? data.version : undefined,
    durationMs: 'ms' in data ? data.ms : undefined,
    topFrame: frame ? frame.file + ':' + frame.line : nativeFrame
  })) {
    if (value !== undefined && summarySchema.safeParse({ ...result, [key]: value }).success)
      Object.assign(result, { [key]: value });
  }
  return result;
}

// Keep relationships within the slice, never the identifiers used for local history.
export function payload(
  target: Target,
  device: Incident['device'],
  tier: Incident['tier'],
  primary: Row,
  rows: Row[],
  session: string,
  now: number
) {
  const ids = new Map<string, string>();
  function id(key: string) {
    const value = ids.get(key) ?? randomUUID();
    ids.set(key, value);
    return value;
  }
  const selected = [
    primary,
    ...rows
      .filter((r) => tier === 'perf' || r.event !== 'reveal.outcome')
      .filter((r) => !(r.at === primary.at && r.span === primary.span && r.event === primary.event))
      .sort(
        (a, b) =>
          Number(b.event === 'acp.failure') - Number(a.event === 'acp.failure') ||
          Number(b.event === 'reveal.outcome') - Number(a.event === 'reveal.outcome') ||
          Number(!!b.reference) - Number(!!a.reference)
      )
  ];
  const incident: Incident = {
    schemaVersion: 1,
    tier,
    sentAt: new Date(now).toISOString(),
    ephemeralSession: session,
    reference: tier === 'perf' ? null : (primary.reference ?? null),
    app: {
      version: target.version,
      build: target.build,
      channel: target.channel,
      dbEngine: memoryEngine() ?? 'pglite'
    },
    device,
    summary: summary(primary, selected),
    events: []
  };
  let bytes = Buffer.byteLength(JSON.stringify(incident));
  for (const row of selected) {
    const copy = {
      ...row,
      session,
      span: id(row.span),
      request: id(row.request),
      parent: row.parent ? id(row.parent) : undefined
    };
    const size = Buffer.byteLength(JSON.stringify(copy)) + 1;
    if (bytes + size > 65536) continue;
    bytes += size;
    incident.events.push(copy);
    if (incident.events.length === 200) break;
  }
  while (incident.events.length && gzipSync(JSON.stringify(incident)).length > 48 * 1024)
    incident.events.pop();
  incident.events.sort((a, b) => a.at.localeCompare(b.at));
  return incidentSchema.parse(incident);
}
