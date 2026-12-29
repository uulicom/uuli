import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { useThrowawayHome } from './home.ts';
import type { Row } from '#lib/server/diagnostic-events.ts';
const dir = useThrowawayHome('telemetry');
const { memory } = await import('@uuli/memory');
const { openHistory } = await import('#lib/server/diagnostic-store.ts');
const { record, withHistory, trace } = await import('#lib/server/diagnostics.ts');
const { consumeCrash } = await import('#lib/server/diagnostic-environment.ts');
const { Reporter, changeSharing, sharingStatus } = await import('#lib/server/telemetry.ts');
const { incidentSchema } = await import('#lib/server/telemetry-wire.ts');
const { device, payload } = await import('#lib/server/telemetry-payload.ts');
const { telemetryTarget } = await import('#lib/server/telemetry-release.ts');
const { upload } = await import('#lib/server/ai/telemetry-upload.ts');

const target = telemetryTarget('http://127.0.0.1:8787')!;
const enabled = { enabled: true, performance: false, since: 0 };
const ok = async () => true;
function failure(time: number, reference = 'ABBCCDDEEFF0'): Row {
  return {
    at: new Date(time).toISOString(),
    session: randomUUID(),
    request: randomUUID(),
    span: randomUUID(),
    version: '0.0.16',
    build: 'abcdef012345',
    uptimeMs: 1,
    event: 'chat.failed',
    level: 'error',
    reference,
    data: { reason: 'exception' }
  };
}

test('disabled by default, loopback only override, no release secrets in test requests', async () => {
  assert.equal(telemetryTarget('https://telemetry.uuli.com'), null);
  assert.equal(telemetryTarget('http://127.0.0.1:9789@host.test'), null);
  assert.equal(
    telemetryTarget('http://localhost:8080', {
      token: 'a'.repeat(64),
      build: 'abcdef012345',
      version: '0.0.15'
    }),
    null
  );
  assert.equal((await sharingStatus()).enabled, false);
  assert.equal(await changeSharing(true, true), true);
  assert.equal((await sharingStatus()).performance, true);
  await (await memory()).setSetting('access', { privateMode: true });
  assert.equal(await changeSharing(true, false), false);
  assert.equal(await changeSharing(false, false), true);
  assert.equal((await sharingStatus()).performance, false);
  await (await memory()).setSetting('access', { privateMode: false });
});

test('only the selected failure and relevant preceding warnings travel, with no local IDs', async () => {
  let now = Date.now();
  const db = openHistory(join(dir, 'debounce'), () => now);
  const bodies: string[] = [];
  const r = new Reporter(
    db,
    target,
    ok,
    () => now,
    async (_, body) => {
      bodies.push(body);
      return 'sent';
    }
  );
  const parent = failure(now);
  const { validate } = await import('#lib/server/diagnostic-events.ts');
  const nested = validate({
    ...parent,
    span: randomUUID(),
    parent: parent.span,
    event: 'mcp.live',
    data: { tool: 'run_command', reason: 'failed', ms: 4 },
    reference: '012345ABCDE0'
  })!;
  const ai = validate({
    ...parent,
    span: randomUUID(),
    reference: 'ABCDEF000001',
    event: 'ai.ended',
    data: {
      provider: 'claude',
      purpose: 'chat',
      reason: 'failed',
      ms: 12,
      firstLineMs: null,
      firstTextMs: null,
      apiMs: null,
      turns: null,
      tokens: null,
      inputTokens: null,
      outputTokens: null,
      liveCalls: null,
      toolCalls: null,
      toolsDone: null
    }
  })!;
  const warning = validate({
    ...failure(now - 8000),
    event: 'database.operation',
    level: 'warn',
    reference: undefined,
    data: { operation: 'read', failed: false, ms: 1100 }
  })!;
  const local = validate({
    ...parent,
    span: randomUUID(),
    event: 'chat.checkpoint',
    data: { action: 'capture', outcome: 'failed' }
  })!;
  assert.equal(await r.enqueue(local, 'manual'), false);
  for (const row of [
    local,
    warning,
    ai,
    { ...warning, at: new Date(now - 61000).toISOString() },
    failure(now, 'FFFFFFFFFFFE'),
    nested,
    parent
  ])
    assert.ok(db.add(row));
  r.observe(parent);
  await r.pump();
  assert.equal(r.scheduled.size, 0);
  r.apply(enabled);
  r.observe(nested);
  r.observe(ai);
  r.observe(parent);
  now += 11999;
  await r.pump();
  assert.equal(bodies.length, 0);
  now += 1;
  await r.pump();
  assert.equal(bodies.length, 1);
  assert.equal(db.reporting.read('last'), bodies[0]);
  const report = incidentSchema.parse(JSON.parse(bodies[0]));
  assert.equal(report.reference, parent.reference);
  assert.equal(report.events.length, 4);
  assert.equal(report.summary.provider, 'claude');
  assert.equal(
    report.events.find((v) => v.event === 'mcp.live')?.parent,
    report.events.find((v) => v.event === 'chat.failed')?.span
  );
  assert.ok(!bodies[0].includes(parent.session) && !bodies[0].includes(parent.request));
  assert.ok(report.events.every((row) => row.session === report.ephemeralSession));
  for (const bad of [
    { ...report, note: 'private' },
    { ...report, device: { ...report.device, path: 'private' } },
    {
      ...report,
      events: [{ ...report.events[2], data: { reason: 'exception', prompt: 'private' } }]
    }
  ])
    assert.equal(incidentSchema.safeParse(bad).success, false);
  assert.equal(await r.enqueue(parent), false);
  db.close();
});
test('offline queue survives restart, backs off, caps storms, expires, clears on opt out', async () => {
  let now = Date.now();
  const db = openHistory(join(dir, 'outbox'), () => now);
  const r = new Reporter(
    db,
    target,
    ok,
    () => now,
    async () => 'retry'
  );
  r.apply(enabled);
  for (let i = 0; i < 11; i++)
    assert.equal(await r.enqueue(failure(now, i.toString().padStart(12, '0'))), i < 10);
  await r.pump();
  assert.equal(r.state.queue[0].next, now + 30000);
  const again = new Reporter(
    db,
    target,
    ok,
    () => now,
    async () => 'drop'
  );
  again.apply(enabled);
  assert.equal(again.state.queue.length, 10);
  await again.pump();
  assert.equal(again.state.queue.length, 9);
  now += 8 * 86400000;
  await again.pump();
  assert.equal(again.state.queue.length, 0);
  await again.enqueue(failure(now));
  again.apply({ ...enabled, enabled: false });
  assert.equal(again.state.queue.length, 0);
  db.close();
});
test('optional performance waits for idle and session rotates, disabled times are excluded', async () => {
  let now = Date.now();
  const db = openHistory(join(dir, 'perf'), () => now);
  const reports: string[] = [];
  const r = new Reporter(
    db,
    target,
    ok,
    () => now,
    async (_, body) => {
      reports.push(JSON.parse(body).ephemeralSession);
      return 'sent';
    }
  );
  const stall = (): Row => ({
    ...failure(now),
    reference: undefined,
    level: 'warn',
    event: 'run.step',
    data: { step: 'stall', ms: 120 }
  });
  r.apply(enabled);
  r.observe(stall());
  assert.equal(r.perf.length, 0);
  r.apply({ ...enabled, performance: true, since: now + 1 });
  r.observe(stall());
  assert.equal(r.perf.length, 0);
  now += 1;
  r.observe(stall());
  now += 900000;
  await r.pump(false);
  assert.equal(reports.length, 0);
  await r.pump();
  assert.equal(reports.length, 1);
  now += 86400001;
  r.observe(stall());
  await r.pump();
  assert.notEqual(reports[1], reports[0]);
  db.close();
});
test('strict native marker and closed instrumentation cannot preserve text', async () => {
  const db = openHistory(join(dir, 'native'));
  const marker = join(dir, 'telemetry-crash.json');
  const data = {
    signalOrCode: -1,
    line: 20,
    hashedFile: 'abc123abc123',
    reference: '0123456789AB'
  };
  await withHistory(db, async () => {
    for (const input of [{ ...data, raw: 'should never survive' }, data]) {
      writeFileSync(marker, JSON.stringify(input));
      await consumeCrash(dir);
      assert.equal(existsSync(marker), false);
    }
    trace(() => {
      record('connector.writeBlocked', { reason: 'uncertain' }, 'warn');
      record(
        'ai.localIssue',
        { provider: 'lmstudio', kind: 'http', round: 2, outcome: 'failed' },
        'warn'
      );
      record('mcp.permit', { kind: 'computer', reason: 'expired', ms: 8 });
    });
  });
  const rows = db.read(0);
  assert.equal(rows.length, 4);
  assert.equal(rows[0].reference, data.reference);
  const crash = payload(target, await device(), 'crash', rows[0], [], randomUUID(), Date.now());
  assert.equal(crash.summary.topFrame, 'abc123abc123:20');
  const reporter = new Reporter(db, target, ok);
  reporter.apply({ ...enabled, since: Date.parse(rows[0].at) + 1 });
  reporter.observe(rows[0]);
  assert.equal(reporter.scheduled.size, 0);
  db.close();
});
test('strict body bounds, independent ledger entries, signed challenge and permanent rejection', async (t) => {
  const now = Date.now();
  const report = payload(
    target,
    await device(),
    'crash',
    failure(now),
    Array.from({ length: 300 }, () => failure(now)),
    randomUUID(),
    now
  );
  const body = JSON.stringify(report);
  assert.ok(report.events.length <= 200 && Buffer.byteLength(body) <= 65536);
  const token = { nonce: '1'.repeat(32), issuedAt: now, difficulty: 8, sig: '0'.repeat(64) };
  const mem = await memory();
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const [row] = await mem.egress({ limit: 1 });
    calls++;
    assert.equal(row.purpose, 'telemetry');
    assert.equal(row.bytes, Buffer.byteLength(String(init.body)));
    assert.equal(init.redirect, 'error');
    if (url.endsWith('challenge')) return Response.json(token);
    const headers = new Headers(init.headers);
    const message = token.nonce + ':' + createHash('sha256').update(body).digest('hex');
    assert.equal(
      headers.get('X-Uuli-Sig'),
      createHmac('sha256', Buffer.from(target.token, 'hex')).update(message).digest('hex')
    );
    assert.equal(
      createHash('sha256')
        .update(message + ':' + headers.get('X-Uuli-Pow'))
        .digest()[0],
      0
    );
    return new Response(null, { status: 403 });
  });
  const signal = new AbortController().signal;
  assert.equal(await upload(target, body, signal, ok), 'drop');
  assert.equal(calls, 2);
  await assert.rejects(upload(target, body, signal, async () => false));
  assert.equal(calls, 2);
});

test('private mode prevents an upload, and revocation cancels in-flight work', async () => {
  let allowed = false;
  const db = openHistory(join(dir, 'pause'));
  let sent = 0;
  const r = new Reporter(
    db,
    target,
    async () => allowed,
    Date.now,
    async (_, body, signal) => {
      sent++;
      return new Promise((resolve) =>
        signal.addEventListener('abort', () => resolve('retry'), { once: true })
      );
    }
  );
  r.apply(enabled);
  await r.enqueue(failure(Date.now()));
  await r.pump();
  assert.equal(sent, 0);
  allowed = true;
  const pending = r.pump();
  await new Promise((resolve) => setImmediate(resolve));
  r.apply({ ...enabled, enabled: false });
  await pending;
  assert.equal(sent, 1);
  assert.equal(r.state.queue.length, 0);
  assert.equal(db.reporting.read('last'), undefined);
  db.close();
});

test('only performance reports carry Reveal outcomes', async () => {
  const crash = failure(Date.now());
  const outcome: Row = {
    ...failure(Date.now()),
    reference: undefined,
    event: 'reveal.outcome',
    level: 'info',
    data: { outcome: 'recovered' }
  };
  const sample = await device();
  for (const tier of ['manual', 'crash'] as const) {
    const report = payload(target, sample, tier, crash, [outcome], randomUUID(), Date.now());
    assert.equal(report.events.length, 1);
    assert.equal(
      incidentSchema.safeParse({ ...report, events: [...report.events, outcome] }).success,
      false
    );
  }
  assert.equal(
    payload(target, sample, 'perf', outcome, [], randomUUID(), Date.now()).events[0].event,
    'reveal.outcome'
  );
});

test('local daily counter respects opt-out, Private mode, concurrent windows and Pacific rollover', async (t) => {
  const { setDaily, countDay } = await import('#lib/server/activity-count.ts');
  const old = process.env.VITE_UULI_DESKTOP_DEV;
  process.env.VITE_UULI_DESKTOP_DEV = 'daily';
  t.after(() => {
    if (old === undefined) delete process.env.VITE_UULI_DESKTOP_DEV;
    else process.env.VITE_UULI_DESKTOP_DEV = old;
  });
  const db = await memory();
  await db.setSetting('access', { sources: {} });
  const now = new Date('2026-01-01T23:59:59Z');
  assert.equal(await countDay(now), false);
  await setDaily(false, true);
  await setDaily(true, true);
  assert.equal(await countDay(now), false);
  await setDaily(true, false);
  assert.equal((await Promise.all([countDay(now), countDay(now)])).filter(Boolean).length, 1);
  assert.equal(await countDay(new Date(+now + 1000)), false);
  assert.equal(await countDay(new Date('2026-01-02T07:59:59Z')), false);
  const tomorrow = new Date('2026-01-02T08:00:00Z');
  await db.setSetting('access', { privateMode: true });
  assert.equal(await countDay(tomorrow), false);
  await db.setSetting('access', { privateMode: false });
  assert.equal(await countDay(tomorrow), true);
  assert.equal(await countDay(now), false);
  assert.equal(await countDay(new Date('2026-07-01T06:59:59Z')), true);
  assert.equal(await db.getSetting('dailyCountDay'), '2026-06-30');
  assert.equal(await countDay(new Date('2026-07-01T07:00:00Z')), true);
  assert.equal(await db.getSetting('dailyCountDay'), '2026-07-01');
  // An older build may already have claimed the next UTC date before the upgrade.
  await db.setSetting('dailyCountDay', '2026-07-02');
  assert.equal(await countDay(new Date('2026-07-02T01:00:00Z')), false);
  assert.equal(await countDay(new Date('2026-07-02T07:00:00Z')), false);
  assert.equal(await countDay(new Date('2026-07-03T07:00:00Z')), true);
});

test('activity uses a separate scope and rechecks permission before the signed request', async (t) => {
  const original = process.env;
  process.env = { ...original, UULI_TELEMETRY_URL: target.endpoint, UULI_APP: '0' };
  t.after(() => {
    process.env = original;
  });
  const { postActivity } = await import('#lib/server/ai/telemetry-upload.ts');
  let calls = 0,
    allowed = true;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls++;
    assert.equal(url, target.endpoint + '/v1/active/challenge');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'error');
    assert.deepEqual(Object.keys(JSON.parse(String(init.body))).sort(), [
      'build',
      'platform',
      'version'
    ]);
    allowed = false;
    return Response.json({
      nonce: '2'.repeat(32),
      issuedAt: Date.now(),
      difficulty: 8,
      sig: 'a'.repeat(64)
    });
  });
  await assert.rejects(
    postActivity(async () => allowed),
    /paused/
  );
  assert.equal(calls, 1);
  assert.equal(await postActivity(ok, true), 'preview');
  assert.equal(calls, 1);
});

test('ACP reports keep only fixed failure categories through chat deduplication', async () => {
  const db = openHistory(join(dir, 'acp-incident'));
  try {
    const { validate } = await import('#lib/server/diagnostic-events.ts');
    const chat = failure(Date.now());
    const data = { agent: 'acp-other', reason: 'reply', ms: 123 };
    const row = validate({
      ...chat,
      span: randomUUID(),
      event: 'acp.failure',
      reference: 'AABBCC112233',
      data
    })!;
    assert.ok(row);
    for (const extra of [
      { agent: 'Example private name' },
      { reason: 'sensitive error' },
      { path: '/private/example' },
      { prompt: 'sensitive' },
      { reply: 'sensitive' },
      { args: [] }
    ]) {
      assert.equal(db.add({ ...row, data: { ...data, ...extra } }), false);
    }
    const local = validate({
      ...chat,
      event: 'provider.action',
      data: { provider: 'acp', operation: 'login', ms: 123, reason: 'failed' }
    })!;
    for (const item of [row, local, chat]) assert.ok(db.add(item));
    const reporter = new Reporter(db, target, ok);
    reporter.observe(row);
    assert.equal(reporter.scheduled.size, 0);
    reporter.apply(enabled);
    reporter.observe(row);
    reporter.observe(chat);
    assert.equal(reporter.scheduled.size, 1);
    assert.equal(await reporter.enqueue(chat), true);
    const report = reporter.state.queue[0].report;
    assert.deepEqual(report.summary, {
      primaryEvent: 'chat.failed',
      provider: 'acp-other',
      reason: 'reply',
      durationMs: 123
    });
    assert.deepEqual(report.events.map((e) => e.event).sort(), ['acp.failure', 'chat.failed']);
    assert.doesNotMatch(JSON.stringify(report), /sensitive|private|Example/);
    reporter.apply({ ...enabled, enabled: false });
    assert.equal(reporter.state.queue.length, 0);
  } finally {
    db.close();
  }
});
