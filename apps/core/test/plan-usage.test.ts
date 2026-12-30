import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
useThrowawayHome('plan-usage', { scan: true, closeMemory: true });
const { observePlan, planUsage, clearPlan } = await import('../src/lib/server/ai/plan-usage.ts');
const claude = { cli: 'claude' as const, profileDir: 'fictional-one' };
const codex = { ...claude, cli: 'codex' as const };
const now = Date.UTC(2026, 0, 1);
test('Codex identifies the weekly window by duration and ignores unrelated buckets and late reads', () => {
  const watch = observePlan(codex);
  const week = { windowDurationMins: 10080, usedPercent: 9, resetsAt: now / 1000 + 600 };
  watch.codex(
    {
      rateLimitsByLimitId: {
        codex: {
          primary: { windowDurationMins: 300, usedPercent: 100 },
          secondary: week,
          credits: { balance: 12345 }
        }
      }
    },
    now
  );
  assert.equal(planUsage(codex, now)?.week?.left, 91);
  assert.equal(planUsage(codex, now)?.fiveHours, undefined);
  assert.ok(!JSON.stringify(planUsage(codex, now)).includes('balance'));
  watch.codex({ rateLimits: { primary: { ...week, usedPercent: 100 } } }, now + 2);
  watch.codex({ rateLimits: { secondary: week } }, now + 1);
  watch.codex({ rateLimits: { limitId: 'other', primary: week } }, now + 3);
  assert.equal(planUsage(codex, now + 3)?.week?.left, 0);
  assert.equal(planUsage(codex, now + 600000), undefined);
});
test('Claude only shows the windows this profile reports and expires them separately', () => {
  const watch = observePlan(claude);
  const limits = {
    seven_day: { utilization: 7, utilization_precise: 6.2 },
    five_hour: {
      utilization: 100,
      utilization_precise: 99.9,
      resets_at: new Date(now + 2000).toISOString()
    }
  };
  watch.claude({ rate_limits_available: true, rate_limits: limits }, now);
  assert.equal(planUsage(claude, now)?.week?.left, 93.8);
  assert.equal(planUsage(claude, now)?.fiveHours?.left, 0);
  assert.equal(planUsage({ ...claude, profileDir: 'fictional-two' }, now), undefined);
  assert.equal(planUsage(codex, now), undefined);
  assert.equal(planUsage(claude, now + 2000)?.fiveHours, undefined);
  watch.claude(
    {
      rate_limits_available: true,
      rate_limits: { seven_day: { utilization: 0 }, five_hour: null }
    },
    now + 3000
  );
  assert.equal(planUsage(claude, now + 3000)?.fiveHours, undefined);
  assert.equal(planUsage(claude, now + 3000)?.week?.left, 100);
  assert.equal(planUsage(claude, now + 3000 + 15 * 60000), undefined);
});
test('unsupported, invalid and stale readings never become allowances', () => {
  const watch = observePlan(claude);
  const submit = (usage: unknown) =>
    watch.claude({ rate_limits_available: true, rate_limits: { five_hour: usage } }, now);
  for (const utilization of [null, -1, 101, '0', Infinity, NaN]) {
    submit({ utilization });
    assert.equal(planUsage(claude, now), undefined);
  }
  submit({ utilization: 2, resets_at: 'bad' });
  assert.equal(planUsage(claude, now), undefined);
  submit({ utilization: 2 });
  assert.equal(planUsage(claude, now)?.fiveHours?.left, 98);
  watch.claude({ rate_limits_available: false, rate_limits: null }, now);
  assert.equal(planUsage(claude, now), undefined);
  assert.equal(watch.begin(now), now);
  assert.equal(observePlan(claude).begin(now + 1), undefined);
  assert.equal(watch.begin(now + 60000), now + 60000);
  clearPlan(claude);
});

test('Grok accepts only identified plan windows, throttles refresh and ignores session totals', () => {
  const agent = { cli: 'grok' as const, profileDir: 'fictional-grok' };
  const observer = observePlan(agent);
  assert.equal(observer.begin(now), now);
  assert.equal(observer.begin(now + 59000), undefined);
  assert.equal(observer.begin(now + 60000), now + 60000);
  observer.grok({ tokens: 789, usage: 12 }, now);
  observer.grok({ weekly: { remaining_percent: 110 } }, now);
  assert.equal(planUsage(agent, now), undefined);
  observer.grok(
    { rate_limits: { weekly: { remaining_fraction: 0.75 }, five_hour: { used_percent: 15 } } },
    now
  );
  assert.equal(planUsage(agent, now)?.week?.left, 75);
  assert.equal(planUsage(agent, now)?.fiveHours?.left, 85);
  assert.equal(planUsage(agent, now + 900001), undefined);
});

test('Codex five-hour exhaustion pauses workers without changing weekly display', async () => {
  const { workerLimited } = await import('#lib/server/ai/plan-usage.ts');
  const agent = { ...codex, profileDir: 'quota' };
  const resetsAt = Math.floor(Date.now() / 1000) + 600;
  observePlan(agent).codex({
    rateLimits: {
      primary: { windowDurationMins: 300, usedPercent: 100, resetsAt },
      secondary: { windowDurationMins: 10080, usedPercent: 20, resetsAt }
    }
  });
  assert.equal(planUsage(agent)?.week?.left, 80);
  assert.equal(workerLimited(agent), true);
});
