// Plan limits include activity outside Uuli. The token ledger cannot reconstruct them.
// Only keep the two display windows in this process, never the raw account response.
import type { AgentChoice } from '@uuli/contract';
import type { PlanUsage, PlanWindow } from '../../chats/models.ts';
import { providerHealth, providerKey, sortingPaused } from './health.ts';

const cache = new Map<string, PlanUsage>();
const attempts = new Map<string, number>();
const object = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

function reading(used: unknown, reset: unknown, now: number): PlanWindow | undefined {
  if (typeof used !== 'number' || !Number.isFinite(used) || used < 0 || used > 100) return;
  const resetsAt =
    typeof reset === 'string'
      ? Date.parse(reset)
      : typeof reset === 'number'
        ? reset * 1000
        : undefined;
  if (
    resetsAt !== undefined &&
    (!Number.isFinite(resetsAt) || resetsAt <= now || resetsAt > 8.64e15)
  )
    return;
  return {
    left: Math.round((100 - used) * 10) / 10,
    asOf: now,
    resetsAt,
    expires: Math.min(now + 15 * 60_000, resetsAt ?? Infinity)
  };
}

function activeWindows(agent: AgentChoice, now: number) {
  const key = providerKey(agent);
  const entry = cache.get(key);
  if (!entry) return;
  const fresh = (w?: PlanWindow) => (w && w.expires > now ? w : undefined);
  const week = fresh(entry.week),
    fiveHours = fresh(entry.fiveHours);
  if (week || fiveHours) {
    const active = { week, fiveHours, asOf: entry.asOf };
    if (week !== entry.week || fiveHours !== entry.fiveHours) cache.set(key, active);
    return active;
  }
  cache.delete(key);
}

export function planUsage(agent: AgentChoice, now = Date.now()) {
  const usage = activeWindows(agent, now);
  // The Codex composer reports the weekly window. Scheduling also uses its shorter window.
  if (agent.cli !== 'codex') return usage;
  return usage?.week ? { week: usage.week, fiveHours: undefined, asOf: usage.asOf } : undefined;
}

// Whether new work would wait. This includes the Codex five-hour window, which is never displayed.
export function workerLimited(agent: AgentChoice, probe = false, now = Date.now()) {
  const health = providerHealth(agent);
  if (!probe && health?.issue === 'limit' && health.retryAt > now) return true;
  const plan = activeWindows(agent, now);
  return plan?.week?.left === 0 || plan?.fiveHours?.left === 0;
}

export function clearPlan(agent: AgentChoice) {
  const key = providerKey(agent);
  attempts.delete(key);
  cache.delete(key);
}

export type PlanObserver = ReturnType<typeof observePlan>;
export function observePlan(agent: AgentChoice) {
  const key = providerKey(agent);
  function save(now: number, week?: PlanWindow, fiveHours?: PlanWindow) {
    if ((cache.get(key)?.asOf ?? 0) > now) return;
    if (!week && !fiveHours) cache.delete(key);
    else cache.set(key, { week, fiveHours, asOf: now });
  }
  return {
    // Ask on an already running, authenticated connection only. Overlapping
    // chats share this throttle. Passive Codex notifications remain live.
    begin(now = Date.now()) {
      if (now - (attempts.get(key) ?? -Infinity) < 60_000) return;
      attempts.set(key, now);
      return now;
    },
    codex(raw: unknown, now = Date.now()) {
      const data = object(raw);
      const bucket = object(object(data.rateLimitsByLimitId).codex ?? data.rateLimits);
      if (bucket.limitId != null && bucket.limitId !== 'codex') return;
      const windows = [object(bucket.primary), object(bucket.secondary)];
      const week = windows.find((w) => w.windowDurationMins === 7 * 24 * 60);
      const hours = windows.find((w) => w.windowDurationMins === 300);
      const weekly = reading(week?.usedPercent, week?.resetsAt, now);
      const short = reading(hours?.usedPercent, hours?.resetsAt, now);
      if (!weekly && !short) return;
      // A partial notification must neither erase nor renew the other window.
      const previous = activeWindows(agent, now);
      save(now, weekly ?? previous?.week, short ?? previous?.fiveHours);
    },
    // Only display explicitly identified plan windows. Session token/cost totals
    // and an unlabelled limit cannot tell us the user's remaining weekly budget.
    grok(raw: unknown, now = Date.now()) {
      const data = object(raw);
      const limits = object(data.rate_limits ?? data);
      function window(raw: unknown) {
        const w = object(raw);
        const used = w.used_percent ?? w.utilization;
        const reset = w.resets_at ?? w.reset_time;
        if (used !== undefined) return reading(used, reset, now);
        if (typeof w.remaining_fraction === 'number')
          return reading(100 * (1 - w.remaining_fraction), reset, now);
        if (typeof w.remaining_percent === 'number')
          return reading(100 - w.remaining_percent, reset, now);
        return;
      }
      const week = window(limits.seven_day ?? limits.weekly);
      const hours = window(limits.five_hour ?? limits['5h']);
      if (week || hours) save(now, week, hours);
    },
    agy(raw: unknown, model?: string, now = Date.now()) {
      const data = object(object(object(raw).command).data);
      const groups = Array.isArray(data.groups) ? data.groups.map(object) : [];
      if (!groups.length) return;
      const thirdParty = /claude|gpt/i.test(model ?? '');
      const group =
        groups.find((g) =>
          thirdParty
            ? /claude|gpt/i.test(String(g.name ?? ''))
            : /gemini/i.test(String(g.name ?? ''))
        ) ?? groups[0];
      const buckets = Array.isArray(group.buckets) ? group.buckets.map(object) : [];
      function bucket(kind: 'weekly' | '5h') {
        const b = buckets.find((entry) => entry.window === kind);
        if (
          !b ||
          typeof b.remaining_fraction !== 'number' ||
          !Number.isFinite(b.remaining_fraction)
        )
          return;
        const clamped = Math.max(0, Math.min(1, b.remaining_fraction));
        return reading((1 - clamped) * 100, b.reset_time, now);
      }
      save(now, bucket('weekly'), bucket('5h'));
    },
    claude(raw: unknown, now = Date.now()) {
      const data = object(raw);
      if (data.rate_limits_available === false) return save(now);
      if (data.rate_limits_available !== true || !data.rate_limits) return;
      const limits = object(data.rate_limits);
      function window(value: unknown) {
        const w = object(value);
        return reading(
          w.utilization === 100 ? 100 : (w.utilization_precise ?? w.utilization),
          w.resets_at,
          now
        );
      }
      save(now, window(limits.seven_day), window(limits.five_hour));
    }
  };
}

const foreground = new Map<string, number>();
export function foregroundCall(agent: AgentChoice) {
  const key = providerKey(agent);
  foreground.set(key, (foreground.get(key) ?? 0) + 1);
  return () => {
    const left = (foreground.get(key) ?? 1) - 1;
    if (!left) foreground.delete(key);
    else foreground.set(key, left);
  };
}
export function backgroundPaused(agent: AgentChoice, now = Date.now()) {
  if (sortingPaused(agent, now)) return true;
  if (!foreground.has(providerKey(agent))) return false;
  const usage = activeWindows(agent, now);
  return Math.min(usage?.week?.left ?? 100, usage?.fiveHours?.left ?? 100) <= 10;
}
