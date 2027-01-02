import { dailyStatus } from './activity-count.ts';
import { randomUUID } from 'node:crypto';
import { memory } from '@uuli/memory';
import { DAY_MS, HOUR_MS, type AccessChoice } from '@uuli/contract';
import { z } from 'zod';
import { history, observeDiagnostics } from './diagnostics.ts';
import type { History } from './diagnostic-store.ts';
import type { Row } from './diagnostic-events.ts';
import { incidentSchema, type Incident } from './telemetry-wire.ts';
import { telemetryTarget, type Target } from './telemetry-release.ts';
import { device, metric, payload } from './telemetry-payload.ts';
import { upload } from './ai/telemetry-upload.ts';

const choice = z.strictObject({
  enabled: z.boolean(),
  performance: z.boolean(),
  since: z.int().nonnegative()
});
const pending = z.strictObject({
  at: z.int(),
  next: z.int(),
  attempt: z.int().nonnegative(),
  report: incidentSchema
});
const stateSchema = z.strictObject({
  queue: z.array(pending).max(20),
  attempts: z.array(z.int()).max(10),
  recent: z.array(z.strictObject({ at: z.int(), key: z.string().max(100) })).max(10)
});
type Consent = z.output<typeof choice>;
type State = z.output<typeof stateSchema>;
type Tier = Incident['tier'];
const off = { enabled: false, performance: false, since: 0 };

async function preferences() {
  const mem = await memory();
  const saved = choice.safeParse(await mem.getSetting('telemetry')).data;
  const privateMode = (await mem.getSetting<AccessChoice>('access'))?.privateMode === true;
  return { saved, privateMode };
}
// Keep local-only diagnostics out of both primary reports and their context.
const localOnly = (row: Row) =>
  row.event === 'desktop.runtime' ||
  row.event === 'chat.checkpoint' ||
  row.event === 'acp.connect' ||
  row.event === 'acp.permissionDenied' ||
  row.event === 'prices.check' ||
  ('provider' in row.data && row.data.provider === 'acp') ||
  ('by' in row.data && row.data.by === 'acp');
const priority = (event: Row['event']) =>
  ['chat.failed', 'startup.failed', 'app.crash'].includes(event) ? 2 : 1;

export class Reporter {
  db: History;
  target: Target;
  now: () => number;
  deliver: typeof upload;
  allowed: (tier: Tier) => Promise<boolean>;
  state: State = { queue: [], recent: [], attempts: [] };
  consent = off;
  session = randomUUID();
  rotateAt = 0;
  perfAt = 0;
  perf: Row[] = [];
  resources?: Row['data'];
  scheduled = new Map<string, { row: Row; due: number }>();
  sending = false;
  controller = new AbortController();

  constructor(
    db: History,
    target: Target,
    allowed: (tier: Tier) => Promise<boolean>,
    now = Date.now,
    deliver = upload
  ) {
    this.db = db;
    this.target = target;
    this.now = now;
    this.deliver = deliver;
    this.allowed = allowed;
    this.perfAt = now() + 15 * 60_000;
    try {
      const raw = db.reporting.read('pending');
      if (typeof raw === 'string') this.state = stateSchema.parse(JSON.parse(raw));
    } catch {
      /* A corrupt outbox is disposable. */
    }
  }
  persist() {
    this.db.reporting.write('pending', JSON.stringify(this.state));
  }
  apply(consent: Consent) {
    this.controller.abort();
    this.controller = new AbortController();
    this.consent = consent;
    this.perf = [];
    this.resources = undefined;
    this.scheduled.clear();
    this.trim();
    this.state.queue = this.state.queue.filter(
      ({ report }) =>
        report.tier === 'manual' ||
        (consent.enabled && (report.tier !== 'perf' || consent.performance))
    );
    try {
      this.persist();
    } catch {
      /* A full history cannot prevent switching off. */
    }
  }
  clear() {
    this.state = { queue: [], recent: [], attempts: [] };
    this.apply(this.consent);
  }
  trim() {
    const now = this.now();
    this.state.attempts = this.state.attempts.filter((at) => at > now - HOUR_MS && at <= now);
    this.state.recent = this.state.recent.filter(({ at }) => at > now - HOUR_MS && at <= now);
    this.state.queue = this.state.queue.filter(({ at }) => at > now - 7 * DAY_MS && at <= now);
  }
  observe(row: Row) {
    if (localOnly(row) || !this.consent.enabled || Date.parse(row.at) < this.consent.since) return;
    if (row.event === 'app.resources') this.resources = row.data;
    if (this.consent.performance && metric(row)) {
      if (this.perf.length === 200) {
        const index = this.perf.findIndex((r) => r.event !== 'reveal.outcome');
        if (index < 0 && row.event !== 'reveal.outcome') return;
        this.perf.splice(Math.max(index, 0), 1);
      }
      this.perf.push(row);
    }
    if (row.level !== 'error' || !row.reference) return;
    const prev = this.scheduled.get(row.request);
    if (!prev && this.scheduled.size >= 20) return;
    if (!prev || priority(row.event) >= priority(prev.row.event))
      this.scheduled.set(row.request, { row, due: this.now() + 12_000 });
  }
  async enqueue(row: Row, tier: Tier = 'crash') {
    if (localOnly(row)) return false;
    const signal = this.controller.signal;
    const sample = await device(this.resources);
    if (signal.aborted) return false;
    this.trim();
    const now = this.now();
    const key = row.event + ':' + row.reference;
    if (
      tier !== 'perf' &&
      (this.state.recent.some((r) => r.key === key) || this.state.recent.length >= 10)
    )
      return false;
    const rows =
      tier === 'perf' ? this.perf : this.db.slice(row, tier === 'manual' ? 0 : this.consent.since);
    const report = payload(
      this.target,
      sample,
      tier,
      row,
      rows.filter((r) => !localOnly(r)),
      this.session,
      now
    );
    if (tier !== 'perf') this.state.recent.push({ at: now, key });
    if (this.state.queue.length >= 20) this.state.queue.shift();
    this.state.queue.push({ at: now, next: now, attempt: 0, report });
    this.persist();
    return true;
  }
  async pump(idle = true) {
    if (this.sending) return;
    this.sending = true;
    try {
      const now = this.now();
      const count = this.state.queue.length;
      this.trim();
      if (count !== this.state.queue.length) this.persist();
      for (const [id, { due, row }] of this.scheduled) {
        if (now < due) continue;
        this.scheduled.delete(id);
        await this.enqueue(row);
      }
      if (idle && now >= this.perfAt && this.perf.length) {
        await this.enqueue(this.perf.at(-1)!, 'perf');
        this.perf = [];
        this.perfAt = now + 15 * 60_000;
      }
      const job = this.state.queue.find(
        (q) => q.next <= now && (q.report.tier === 'perf' ? idle : this.state.attempts.length < 10)
      );
      if (!job) return;
      const { signal } = this.controller;
      const allowed = () => this.allowed(job.report.tier);
      if (!(await allowed()) || signal.aborted) return;
      if (job.report.tier !== 'perf') this.state.attempts.push(now);
      if (now >= this.rotateAt) {
        this.session = randomUUID();
        this.rotateAt = now + DAY_MS;
      }
      const report = job.report;
      report.sentAt = new Date(now).toISOString();
      report.ephemeralSession = this.session;
      for (const row of report.events) row.session = this.session;
      const body = JSON.stringify(report);
      const result = await this.deliver(this.target, body, signal, allowed).catch(() => 'retry');
      if (signal.aborted) return;
      if (result === 'sent') this.db.reporting.write('last', body);
      if (result === 'retry') {
        job.next = now + Math.min(HOUR_MS, 30_000 * 2 ** job.attempt++);
      } else this.state.queue = this.state.queue.filter((q) => q !== job);
      this.persist();
    } finally {
      this.sending = false;
    }
  }
}

let reporter: Reporter | undefined;
let paused = true;
async function allow(tier: Tier) {
  const { saved, privateMode } = await preferences();
  return (
    !privateMode &&
    !paused &&
    (tier === 'manual' || (saved?.enabled === true && (tier !== 'perf' || saved.performance)))
  );
}
export function clearReports() {
  reporter?.clear();
}
export function pauseTelemetry() {
  paused = true;
  reporter?.apply(off);
}
export async function reloadTelemetry(afterPrivate = false) {
  const { saved, privateMode } = await preferences();
  if (afterPrivate && saved) {
    saved.since = Date.now();
    await (await memory()).setSetting('telemetry', saved);
  }
  paused = privateMode;
  reporter?.apply(privateMode ? off : (saved ?? off));
}

// Listen before startup diagnostics. Never open the memory database during maintenance.
export function prepareTelemetry(db: History) {
  const target = telemetryTarget();
  if (!target) return;
  const startup: Row[] = [];
  observeDiagnostics((row) => {
    if (startup.length < 100) startup.push(row);
  });
  return async (idle: () => boolean) => {
    const current = new Reporter(db, target, allow);
    reporter = current;
    await reloadTelemetry();
    // A startup failure may have stopped the core before it could open memory. Recover it
    // once, only if the user had already enabled reporting before that failure.
    const previous = Number(db.reporting.read('started') ?? 0);
    const now = Date.now();
    db.reporting.write('started', String(now));
    if (previous && current.consent.enabled) {
      for (const row of db.failures())
        if (row.event === 'startup.failed' && Date.parse(row.at) >= previous) current.observe(row);
    }
    for (const row of startup) current.observe(row);
    observeDiagnostics((row) => current.observe(row));
    setInterval(() => {
      if (!paused && (current.consent.enabled || current.state.queue.length))
        void current.pump(idle()).catch(() => {});
    }, 2000).unref();
  };
}
export async function sharingStatus() {
  const { saved, privateMode } = await preferences();
  const db = history();
  const last = db?.reporting.read('last');
  let inspected: string | null = null;
  try {
    if (typeof last === 'string' && incidentSchema.safeParse(JSON.parse(last)).success)
      inspected = last;
  } catch {
    /* Skip a corrupt local copy. */
  }
  const references =
    db?.failures().map((r) => ({ at: r.at, reference: r.reference!, event: r.event })) ?? [];
  return {
    enabled: saved?.enabled ?? false,
    performance: saved?.performance ?? false,
    daily: await dailyStatus(),
    chosen: !!saved,
    privateMode,
    available: !!reporter,
    last: inspected,
    references
  };
}
export async function changeSharing(enabled: boolean, performance: boolean) {
  const { privateMode } = await preferences();
  if (enabled && privateMode) return false;
  paused = true;
  reporter?.controller.abort();
  const saved = { enabled, performance: enabled && performance, since: Date.now() };
  await (await memory()).setSetting('telemetry', saved);
  await reloadTelemetry();
  return true;
}
export async function shareOne(reference: string, request: string) {
  if (!reporter || !(await allow('manual'))) return false;
  const row = reporter.db.failure(reference, request);
  return !!row && reporter.enqueue(row, 'manual');
}
