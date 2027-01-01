import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { beforeEach, test } from 'node:test';
import { strFromU8, unzipSync } from 'fflate';
import { useThrowawayHome } from './home.ts';

const root = useThrowawayHome('usage-summary', { scan: true, closeMemory: true });
const home = process.env.UULI_SCAN_HOME!;
const bin = join(home, 'bin');
mkdirSync(bin);
process.env.PATH = bin + delimiter + process.env.PATH;
process.env.UULI_APP = '1';
process.env.VITE_UULI_DESKTOP_DEV = 'daily';
// Running any of these would leave a mark.
const ran = join(root, 'ran');
for (const name of ['claude', 'codex'])
  writeFileSync(join(bin, name), `#!/bin/sh\necho ${name} >> '${ran}'\n`, { mode: 0o700 });
function profile(name: string, file: string) {
  const dir = join(home, '.' + name);
  mkdirSync(dir);
  writeFileSync(join(dir, file), file.endsWith('.json') ? '{}' : '');
  return dir;
}
const claude = { cli: 'claude' as const, profileDir: profile('claude', 'settings.json') };
const work = { cli: 'claude' as const, profileDir: profile('claude-work', 'settings.json') };
const codex = { cli: 'codex' as const, profileDir: profile('codex', 'config.toml') };

const { memory } = await import('@uuli/memory');
const { previousRange, bucketStarts, tokenReport, tokenSummary } =
  await import('#lib/server/ai/usage.ts');
const { planLimits, usageSummary } = await import('#lib/server/ai/usage-summary.ts');
const { answerUsage } = await import('#lib/server/ai/usage-request.ts');
const { observePlan, clearPlan } = await import('#lib/server/ai/plan-usage.ts');
const { trackRequest } = await import('#lib/server/ai/health.ts');
const { idOf } = await import('#lib/server/chat-models.ts');
const { record, withHistory } = await import('#lib/server/diagnostics.ts');
const { openHistory } = await import('#lib/server/diagnostic-store.ts');
const { bundle } = await import('#lib/server/diagnostic-export.ts');
const { GET } = await import('../src/routes/api/usage/summary/+server.ts');

const mem = await memory();
const access = { agent: claude, sources: {}, folders: [], aiReadsText: true };
await mem.setSetting('access', access);
for (const a of [work, codex]) await mem.setSetting('dev-ai:' + a.cli + ':' + a.profileDir, true);

const HOUR = 3600000;
type Extra = {
  purpose?: string;
  to?: string;
  model?: string | null;
  input?: number;
  output?: number;
  read?: number;
  write?: number;
  ok?: boolean;
};
async function write(at: number, tokens: number | null, extra: Extra = {}) {
  const id = await mem.startEgress({
    to: extra.to ?? 'claude',
    purpose: extra.purpose ?? 'chat',
    profile: 'private-path',
    tools: false,
    bytes: 1,
    withheld: [],
    pieces: null,
    model: extra.model === undefined ? 'model-a' : extra.model
  } as Parameters<typeof mem.startEgress>[0]);
  await mem.finishEgress(id, {
    ok: extra.ok ?? true,
    tokens,
    inputTokens: extra.input,
    outputTokens: extra.output,
    cacheReadTokens: extra.read,
    cacheWriteTokens: extra.write,
    ms: 1
  });
  await mem.db.query('update egress set at=$2 where id=$1', [id, new Date(at).toISOString()]);
}
beforeEach(async () => {
  await mem.db.query('delete from egress');
  for (const a of [claude, work, codex]) clearPlan(a);
});

test('the earlier range covers the same stretch, including across clock changes', () => {
  for (const now of [
    new Date(2026, 2, 9, 11, 23),
    new Date(2026, 10, 2, 11, 23),
    new Date(2026, 4, 20, 0, 0)
  ]) {
    const day = previousRange('24h', now);
    assert.deepEqual(day, { from: +now - 48 * HOUR, until: +now - 24 * HOUR });
    for (const [period, n] of [
      ['7d', 7],
      ['30d', 30]
    ] as const) {
      const { from, until } = previousRange(period, now);
      const [y, m, d] = [now.getFullYear(), now.getMonth(), now.getDate()];
      assert.equal(from, +new Date(y, m, d + 1 - 2 * n));
      assert.equal(until, +new Date(y, m, d - n, now.getHours(), now.getMinutes()));
      assert.ok(until < bucketStarts(period, now)[0]);
    }
  }
});

test('boundary requests fall in one period only and a short ledger claims no change', async () => {
  const now = new Date();
  await write(+now - 24 * HOUR, 10);
  await write(+now - 24 * HOUR - 1, 200);
  const short = await tokenReport('24h', now);
  assert.equal(short.views[0].totals.tokens, 10);
  assert.equal(short.views[0].previous.tokens, 200);
  assert.equal(short.comparison.complete, false);
  await write(+now - 48 * HOUR, 3000);
  await write(+now - 48 * HOUR - 1, 40000);
  const full = await tokenReport('24h', now);
  assert.equal(full.views[0].previous.tokens, 3200);
  assert.equal(full.comparison.complete, true);
  assert.equal(full.comparison.until, +now - 24 * HOUR);
});

test('cache counts stay inside input, and missing is distinct from zero', async () => {
  const now = new Date();
  const at = +now - HOUR;
  await write(at, 120, { input: 100, output: 20, read: 60, write: 10 });
  await write(at, 50, { input: 40, output: 10, read: 0 });
  await write(at, 7, { to: 'codex', model: null });
  await write(at, null, { to: 'codex', model: null, ok: false });
  await write(at - 24 * HOUR, 30, { input: 30, read: 5 });
  await write(at - 24 * HOUR, 9, { to: 'codex', model: 'gone' });
  const report = await tokenReport('24h', now);
  const [all] = report.views;
  assert.partialDeepStrictEqual(all.totals, {
    tokens: 177,
    input: 140,
    output: 30,
    unsplit: 7,
    cacheRead: 60,
    cacheReadReports: 2,
    cacheWrite: 10,
    cacheWriteReports: 1
  });
  assert.partialDeepStrictEqual(all.previous, {
    tokens: 39,
    unsplit: 9,
    cacheRead: 5,
    cacheReadReports: 1,
    cacheWriteReports: 0
  });
  assert.deepEqual(
    all.models.map((m) => [m.provider, m.model, m.tokens, m.requests, m.reported]),
    [
      ['Claude', 'model-a', 170, 2, 2],
      ['Codex', null, 7, 2, 1],
      // Used only in the earlier period.
      ['Codex', 'gone', 0, 0, 0]
    ]
  );
  assert.equal(all.models[2].previous.tokens, 9);
  const top = (await tokenSummary('24h', now)).models;
  assert.deepEqual(
    top.map((m) => m.model),
    ['model-a', null]
  );
  assert.equal(all.models[0].previous.tokens, 30);
  assert.equal(all.models[1].previous.requests, 0);
  assert.equal(all.models[1].failedWithoutCount, 1);
  assert.equal(all.models[1].cacheReadReports, 0);
  const own = report.views.find((v) => v.name === 'Codex')!;
  assert.equal(own.totals.tokens, 7);
  assert.equal(own.previous.tokens, 9);
  assert.deepEqual(
    own.models.map((m) => m.model),
    [null, 'gone']
  );
  assert.equal(all.features[0].previous.tokens, 39);
});

test('the summary, each view and its models add up to the same totals', async () => {
  const now = new Date();
  // The start of the earlier period moves with the calendar, so spread requests over 62 days.
  for (let i = 0; i < 62; i++)
    await write(+now - i * 24 * HOUR - (i ? HOUR : 0), 10 + i, {
      to: i % 3 ? 'claude' : 'codex',
      model: 'm' + (i % 5),
      purpose: i % 2 ? 'chat' : 'sort',
      ...(i % 4 ? { input: 5, output: 2 } : {}),
      ...(i % 6 ? {} : { read: 1 })
    });
  await write(+now, 5000, { purpose: 'live:read_file' });
  for (const period of ['24h', '7d', '30d'] as const) {
    const report = await tokenReport(period, now);
    const summary = await tokenSummary(period, now);
    const [all, ...rest] = report.views;
    assert.deepEqual(summary.totals, all.totals);
    assert.deepEqual(summary.previous, all.previous);
    assert.deepEqual(summary.comparison, report.comparison);
    assert.deepEqual(summary.models, all.models.filter((m) => m.requests).slice(0, 3));
    for (const key of ['tokens', 'requests', 'unsplit', 'cacheRead', 'inputReports'] as const) {
      const sum = (list: Record<typeof key, number>[]) => list.reduce((n, c) => n + c[key], 0);
      assert.equal(sum(all.models), all.totals[key]);
      assert.equal(sum(all.features), all.totals[key]);
      assert.equal(sum(all.buckets), all.totals[key]);
      assert.equal(sum(rest.map((v) => v.totals)), all.totals[key]);
      assert.equal(sum(rest.map((v) => v.previous)), all.previous[key]);
      for (const v of report.views) {
        assert.equal(sum(v.models.map((m) => m.previous)), v.previous[key]);
        assert.equal(sum(v.features.map((f) => f.previous)), v.previous[key]);
      }
    }
  }
});

test('workflow groups keep cache coverage', async () => {
  const now = new Date();
  await write(+now - HOUR, 20, { input: 20, read: 0 });
  await write(+now - HOUR, 30);
  await mem.db.query("update egress set run_id='run-1', workflow_id='flow', stage_id='build'");
  const { workflowUsage, views } = await tokenReport('24h', now);
  const [flow] = workflowUsage['By Workflow'];
  assert.partialDeepStrictEqual(flow, {
    tokens: 50,
    requests: 2,
    reported: 2,
    cacheRead: 0,
    cacheReadReports: 1,
    cacheWriteReports: 0
  });
  assert.equal(views[0].totals.tokens, 50);
});

test('totals minus workflow groups keep unreported work outside them unknown', async () => {
  const now = new Date();
  await write(+now - HOUR, 30, { input: 20, output: 10, read: 5, write: 2 });
  await write(+now - HOUR, 8);
  await write(+now - HOUR, null, { ok: false });
  // Counts beside a missing total are left out of the totals, so the groups leave them out too.
  await write(+now - HOUR, null, { input: 4, output: 3, read: 2, write: 1 });
  await mem.db.query("update egress set run_id='run-1', workflow_id='flow', stage_id='build'");
  await write(+now - HOUR, null);
  await write(+now - HOUR, null, { ok: false });
  const fields = [
    ...['requests', 'reported', 'failedWithoutCount', 'tokens', 'unsplit'],
    ...['input', 'output', 'cacheRead', 'cacheWrite'],
    ...['inputReports', 'outputReports', 'cacheReadReports', 'cacheWriteReports']
  ] as (keyof Awaited<ReturnType<typeof tokenSummary>>['totals'])[];
  const outside = async () => {
    const { views, workflowUsage } = await tokenReport('24h', now);
    const { totals } = views[0];
    assert.deepEqual(Object.keys(totals).sort(), [...fields].sort());
    const rests = Object.values(workflowUsage).map((groups) =>
      Object.fromEntries(
        fields.map((f) => [f, totals[f] - groups.reduce((n, group) => n + group[f], 0)])
      )
    );
    for (const rest of rests) assert.deepEqual(rest, rests[0]);
    return rests[0];
  };
  const none = Object.fromEntries(fields.map((f) => [f, 0]));
  assert.deepEqual(await outside(), { ...none, requests: 2, failedWithoutCount: 1 });
  await write(+now - HOUR, 6, { input: 6, output: 0 });
  assert.deepEqual(await outside(), {
    ...none,
    requests: 3,
    reported: 1,
    failedWithoutCount: 1,
    tokens: 6,
    input: 6,
    inputReports: 1,
    outputReports: 1
  });
});

test('a limit that is not displayed still marks its profile limited until it expires', async () => {
  const now = Date.now();
  const at = (ms: number) => Math.floor((now + ms) / 1000);
  const report = (used: number, week?: number) =>
    observePlan(codex).codex(
      {
        rateLimits: {
          primary: { windowDurationMins: 300, usedPercent: used, resetsAt: at(300_000) },
          ...(week === undefined
            ? {}
            : { secondary: { windowDurationMins: 10080, usedPercent: week, resetsAt: at(HOUR) } })
        }
      },
      now
    );
  const read = async (time: number, agent: typeof claude | typeof codex = codex) =>
    (await planLimits(time)).find((p) => p.id === idOf(agent))!;
  report(100);
  assert.partialDeepStrictEqual(await read(now), { usage: null, limited: true });
  report(100, 20);
  const both = await read(at(300_000) * 1000 - 1);
  assert.equal(both.usage?.week?.left, 80);
  assert.equal(both.usage?.fiveHours, undefined);
  assert.equal(both.limited, true);
  assert.ok(!('limited' in (await read(now, work))));
  const later = await read(at(300_000) * 1000);
  assert.ok(!('limited' in later));
  assert.equal(later.usage?.week?.left, 80);
  report(60, 20);
  assert.ok(!('limited' in (await read(now))));
  // A used-up weekly window is limited too, and it is displayed.
  report(60, 100);
  assert.partialDeepStrictEqual(await read(now), { usage: { week: { left: 0 } }, limited: true });

  // A provider that refused a request for its limit, without reporting any window.
  trackRequest(work)({ ok: false, why: 'limit' }, now);
  const refused = await read(now, work);
  assert.equal(refused.usage, null);
  assert.equal(refused.limited, true);
  assert.ok(!('limited' in (await read(now + 300_000, work))));
  // Signed out, nothing known about the plan can be trusted.
  report(100, 20);
  trackRequest(codex)({ ok: false, why: 'sign-in' }, now);
  const signedOut = await read(now);
  assert.equal(signedOut.usage, null);
  assert.ok(!('limited' in signedOut));
  for (const agent of [work, codex]) trackRequest(agent)({ ok: true }, now);
});

test('plan limits stay with their profile, expire to unknown and run nothing', async () => {
  const now = Date.now();
  const soon = Math.floor(now / 1000) + 600;
  observePlan(codex).codex(
    {
      rateLimits: {
        primary: { windowDurationMins: 300, usedPercent: 50, resetsAt: soon },
        secondary: { windowDurationMins: 10080, usedPercent: 20, resetsAt: soon }
      }
    },
    now
  );
  // A later reading of the other window must not make the weekly one look newer.
  observePlan(codex).codex(
    { rateLimits: { primary: { windowDurationMins: 300, usedPercent: 60, resetsAt: soon } } },
    now + 5000
  );
  observePlan(work).claude(
    { rate_limits_available: true, rate_limits: { five_hour: { utilization: 25 } } },
    now
  );
  const plans = await planLimits(now + 6000);
  const of = (agent: typeof claude | typeof codex, list = plans) =>
    list.find((p) => p.id === idOf(agent))!;
  assert.equal(plans.length, 3);
  assert.equal(of(claude).usage, null);
  assert.equal(of(work).usage?.fiveHours?.left, 75);
  assert.equal(of(work).usage?.week, undefined);
  assert.equal(of(codex).provider, 'Codex');
  assert.equal(of(codex).usage?.fiveHours, undefined);
  assert.partialDeepStrictEqual(of(codex).usage?.week, {
    left: 80,
    asOf: now,
    resetsAt: soon * 1000
  });
  assert.ok(!JSON.stringify(plans).includes(home));
  assert.equal(of(codex, await planLimits(soon * 1000)).usage, null);
  assert.equal(of(work, await planLimits(now + 15 * 60000)).usage, null);

  await mem.setSetting('access', { ...access, privateMode: true });
  assert.deepEqual(await planLimits(), []);
  await mem.setSetting('access', access);
  const { existsSync } = await import('node:fs');
  assert.equal(existsSync(ran), false);
});

test('the summary route checks the period and keeps paths out', async () => {
  const get = (query: string) =>
    GET({ url: new URL('http://localhost/api/usage/summary' + query) } as Parameters<
      typeof GET
    >[0]);
  await write(Date.now() - HOUR, 12);
  const response = await get('');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const body = await response.text();
  assert.equal(JSON.parse(body).period, '24h');
  assert.equal(JSON.parse(body).totals.tokens, 12);
  assert.equal(JSON.parse(body).plans.length, 3);
  assert.ok(!body.includes('private-path') && !body.includes(home));
  assert.equal((await usageSummary('7d')).period, '7d');
  await assert.rejects(() => get('?period=12y'), { status: 400 });
});

test('failed and slow reads report only the view and time, in storage and export', async (t) => {
  const secret = 'invented-model-name@example.invalid';
  const db = openHistory(join(root, 'usage-events'));
  t.after(() => db.close());
  let ms = 0;
  t.mock.method(performance, 'now', () => ms);
  await withHistory(db, async () => {
    await answerUsage('summary', '24h', async () => ({ secret }));
    await answerUsage('report', '7d', async () => {
      ms += 300;
      return { secret };
    });
    await assert.rejects(
      answerUsage('summary', '24h', async () => {
        ms += 20;
        throw new Error(secret);
      })
    );
    await assert.rejects(
      answerUsage('report', secret, async () => ({})),
      { status: 400 }
    );
    // @ts-expect-error no names beside a valid view
    record('usage.failed', { view: 'report', ms: 1, model: secret });
    // @ts-expect-error only the two views
    record('usage.failed', { view: secret, ms: 1 });
  });
  const rows = db.read(0);
  assert.deepEqual(
    rows.map((r) => [r.event, r.data]),
    [
      ['read.slow', { phase: 'usage.report', ms: 300 }],
      ['usage.failed', { view: 'summary', ms: 20 }]
    ]
  );
  assert.ok(!JSON.stringify(rows).includes(secret));
  const files = unzipSync((await bundle(db, { action: 'export', range: 'day' }))!.bytes);
  assert.match(strFromU8(files['events.jsonl']), /"event":"usage.failed"/);
  for (const file of Object.values(files)) assert.ok(!strFromU8(file).includes(secret));
});
