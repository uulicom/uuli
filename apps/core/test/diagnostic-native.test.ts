import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';

const root = useThrowawayHome('voice-diagnostics', { tmp: true });
const { openHistory } = await import('#lib/server/diagnostic-store.ts');
const { withHistory } = await import('#lib/server/diagnostics.ts');
const { voiceTrace } = await import('#lib/server/voice-trace.ts');
const { voiceState, signalBand } = await import('#lib/voice/diagnostics.ts');
const { POST: state } = await import('../src/routes/api/diagnostics/voice/+server.ts');
const { POST: pill } = await import('../src/routes/api/pill/+server.ts');
const { POST: listen } = await import('../src/routes/api/listen/+server.ts');

const privateText = 'fictional-window@example.invalid';
function send(body: unknown, id: string) {
  const request = new Request('http://localhost/api/diagnostics/voice', {
    method: 'POST',
    headers: { 'x-uuli-voice': id },
    body: JSON.stringify(body)
  });
  return voiceTrace(request, () => state({ request } as Parameters<typeof state>[0]));
}

test('only one signal band leaves a clip and a failed local report is harmless', (t) => {
  assert.deepEqual(
    [0, 0.003, 0.2, 1].map((n) => signalBand(new Float32Array([0, -n, 0]))),
    ['silent', 'quiet', 'normal', 'high']
  );
  const sent: string[] = [];
  t.mock.method(globalThis, 'fetch', (_url: string, init: RequestInit) => {
    sent.push(String(init.body));
    throw new Error(privateText);
  });
  const extra = { ms: 32.6, signal: 'quiet' as const, samples: [1234], name: privateText };
  voiceState(randomUUID(), 'dictation', 'captured', extra);
  assert.deepEqual(
    sent.map((s) => JSON.parse(s)),
    [{ mode: 'dictation', reason: 'captured', ms: 33, signal: 'quiet' }]
  );
});

test('one hold links capture, transcription and insertion without keeping the client token or content', async () => {
  const id = randomUUID();
  const dir = join(root, 'trace');
  const db = openHistory(dir);
  await withHistory(db, async () => {
    await send({ mode: 'dictation', reason: 'captured', signal: 'quiet' }, id);
    const url = new URL('http://localhost/api/listen?mode=dictation');
    const request = new Request(url, {
      method: 'POST',
      body: privateText,
      headers: { 'x-uuli-voice': id }
    });
    await voiceTrace(request, () => listen({ request, url } as Parameters<typeof listen>[0]));
    const insert = new Request('http://localhost/api/pill', {
      method: 'POST',
      headers: { 'x-uuli-voice': id },
      body: JSON.stringify({ action: 'dictate', editor: privateText, text: privateText })
    });
    await voiceTrace(insert, () => pill({ request: insert } as Parameters<typeof pill>[0]));
    await send({ mode: 'agent', reason: 'denied' }, randomUUID());
  });
  const rows = db.read(0);
  db.close();
  assert.deepEqual(
    rows.map((r) => r.event),
    ['voice.state', 'voice.transcription', 'pill.action', 'voice.state']
  );
  assert.equal(rows[0].request, rows[1].request);
  assert.equal(rows[0].request, rows[2].request);
  assert.notEqual(rows[0].request, rows[3].request);
  assert.equal(new Set(rows.map((r) => r.span)).size, 4);
  const persisted = readFileSync(join(dir, 'history.sqlite'));
  assert.ok(!persisted.includes(id));
  assert.ok(!persisted.includes(privateText));
});

test('the local voice endpoint rejects unknown metadata and raw values', async () => {
  const db = openHistory(join(root, 'reject'));
  const id = randomUUID();
  await withHistory(db, async () => {
    for (const extra of [
      { mode: privateText },
      { reason: privateText },
      { name: privateText },
      { signal: 0.333 },
      { transcript: privateText },
      { displays: 200 },
      { marks: [{}] },
      { samples: [1, 2, 3] }
    ]) {
      const response = await send({ mode: 'agent', reason: 'live', ...extra }, id);
      assert.equal(response.status, 400);
    }
  });
  assert.deepEqual(db.read(0), []);
  db.close();
});

test('screen and field permission failures keep no helper output', async (t) => {
  const { useLookRunner } = await import('#lib/server/screen/look.ts');
  useLookRunner(async () => ({ ok: true, allowed: false, detail: privateText }));
  t.after(() => useLookRunner(null));
  const db = openHistory(join(root, 'permissions'));
  await withHistory(db, async () => {
    for (const action of ['typing-access', 'cursor']) {
      const request = new Request('http://localhost/api/pill', {
        method: 'POST',
        body: JSON.stringify({ action, context: { app: privateText, window: privateText } })
      });
      await pill({ request } as Parameters<typeof pill>[0]);
    }
  });
  const rows = db.read(0);
  db.close();
  assert.deepEqual(
    rows.map((r) => ('reason' in r.data ? r.data.reason : undefined)),
    ['denied', 'blocked']
  );
  assert.ok(!JSON.stringify(rows).includes(privateText));
});

test('annotation traces keep only the outcome and picture count in storage and export', async () => {
  const { bundle } = await import('#lib/server/diagnostic-export.ts');
  const { unzipSync, strFromU8 } = await import('fflate');
  const dir = join(root, 'drawing');
  const db = openHistory(dir);
  const request = new Request('http://localhost/api/pill', {
    method: 'POST',
    headers: { 'x-uuli-voice': randomUUID() },
    body: JSON.stringify({
      action: 'annotate',
      instruction: privateText,
      context: { app: privateText },
      looks: Array.from({ length: 6 }, (_, i) => 'missing-picture-' + i),
      marks: [{ label: privateText }]
    })
  });
  await withHistory(db, () =>
    voiceTrace(request, () => pill({ request } as Parameters<typeof pill>[0]))
  );
  const events = db.read(0).filter((r) => r.event === 'pill.action');
  const report = await bundle(db, { action: 'export', range: 'day' });
  db.close();
  assert.equal(events.length, 1);
  assert.match(JSON.stringify(events), /"action":"annotate"/);
  assert.match(JSON.stringify(events), /"looks":6/);
  assert.match(JSON.stringify(events), /"reason":"failed"/);
  assert.ok(!readFileSync(join(dir, 'history.sqlite')).includes(privateText));
  assert.ok(report);
  const files = unzipSync(report.bytes);
  assert.match(strFromU8(files['events.jsonl']), /"action":"annotate"/);
  for (const bytes of Object.values(files)) assert.ok(!strFromU8(bytes).includes(privateText));
});

test('only composer, launch, window and drawing outcomes reach saved and exported diagnostics', async () => {
  const { bundle } = await import('#lib/server/diagnostic-export.ts');
  const { unzipSync, strFromU8 } = await import('fflate');
  const dir = join(root, 'drawing-target');
  const db = openHistory(dir);
  const id = randomUUID();
  await withHistory(db, async () => {
    for (const reason of [
      'composer-ready',
      'composer-unavailable',
      'composer-inserted',
      'drawing-window',
      'drawing-page',
      'drawing-frame',
      'drawing-unavailable',
      'drawing-visible',
      'drawing-empty',
      'window-applied',
      'window-blocked',
      'window-mismatch',
      'window-unsupported',
      'window-limited',
      'window-ambiguous',
      'window-missing',
      'window-permission',
      'window-failed',
      'launch-opened',
      'launch-missing',
      'launch-ambiguous',
      'launch-blocked',
      'launch-failed',
      'launch-bridge-failed'
    ]) {
      assert.equal((await send({ mode: 'agent', reason, ms: 32 }, id)).status, 204);
      assert.equal(
        (await send({ mode: 'agent', reason, heard: privateText, name: privateText }, id)).status,
        400
      );
    }
    assert.equal((await send({ mode: 'agent', reason: 'drawing-' + privateText }, id)).status, 400);
    assert.equal((await send({ mode: 'agent', reason: 'launch-' + privateText }, id)).status, 400);
  });
  const rows = db.read(0);
  const report = await bundle(db, { action: 'export', range: 'day' });
  db.close();
  assert.equal(rows.length, 24);
  assert.ok(!readFileSync(join(dir, 'history.sqlite')).includes(privateText));
  assert.ok(report);
  const files = unzipSync(report.bytes);
  assert.match(strFromU8(files['events.jsonl']), /launch-missing/);
  assert.match(strFromU8(files['events.jsonl']), /window-ambiguous/);
  assert.match(strFromU8(files['events.jsonl']), /drawing-page/);
  assert.match(strFromU8(files['events.jsonl']), /composer-inserted/);
  for (const bytes of Object.values(files)) assert.ok(!strFromU8(bytes).includes(privateText));
});

test('pressure reports accept only known levels and export no request content', async () => {
  const { bundle } = await import('#lib/server/diagnostic-export.ts');
  const { unzipSync, strFromU8 } = await import('fflate');
  const dir = join(root, 'pressure');
  const db = openHistory(dir);
  function pressure(level: string) {
    const request = new Request('http://localhost/api/pill', {
      method: 'POST',
      body: JSON.stringify({ action: 'memory-pressure', pressure: level, text: privateText })
    });
    return pill({ request } as never);
  }
  await withHistory(db, async () => {
    await assert.rejects(pressure(privateText), { status: 400 });
    try {
      await pressure('warning');
      await pressure('critical');
    } finally {
      await pressure('normal');
    }
  });
  const rows = db.read(0);
  const report = await bundle(db, { action: 'export', range: 'day' });
  db.close();
  assert.equal(rows.filter((r) => r.event === 'voice.model').length, 3);
  assert.ok(!readFileSync(join(dir, 'history.sqlite')).includes(privateText));
  assert.ok(report);
  const files = unzipSync(report.bytes);
  assert.match(strFromU8(files['events.jsonl']), /"reason":"critical"/);
  for (const bytes of Object.values(files)) assert.ok(!strFromU8(bytes).includes(privateText));
});

test('shortcut and recovery events accept only closed reasons and timings', async () => {
  const id = randomUUID();
  const db = openHistory(join(root, 'mic-recovery'));
  await withHistory(db, async () => {
    for (const reason of [
      'shortcut',
      'shortcut-busy',
      'first-frame',
      'retry-stopped',
      'retry-stalled',
      'retry-silent',
      'recovered',
      'partial'
    ]) {
      const data = { mode: 'dictation', reason, ms: 220 };
      assert.equal((await send(data, id)).status, 204);
      assert.equal((await send({ ...data, device: privateText }, id)).status, 400);
    }
  });
  const rows = db.read(0);
  db.close();
  assert.equal(rows.length, 8);
  assert.equal(new Set(rows.map((r) => r.request)).size, 1);
  assert.ok(!JSON.stringify(rows).includes(privateText));
});

test('desktop preferences keep executable paths and names out of local history and export', async () => {
  const { POST } = await import('../src/routes/api/diagnostics/startup/+server.ts');
  const { bundle } = await import('#lib/server/diagnostic-export.ts');
  const { unzipSync, strFromU8 } = await import('fflate');
  const dir = join(root, 'startup');
  const db = openHistory(dir);
  const submit = (data: unknown) =>
    POST({
      request: new Request('http://localhost/api/diagnostics/startup', {
        method: 'POST',
        body: JSON.stringify(data)
      })
    } as Parameters<typeof POST>[0]);
  await withHistory(db, async () => {
    assert.equal(
      (await submit({ action: 'login', outcome: 'failed', path: privateText })).status,
      400
    );
    assert.equal((await submit({ action: privateText, outcome: 'saved' })).status, 400);
    assert.equal((await submit({ action: 'background', outcome: 'saved' })).status, 204);
  });
  assert.deepEqual(
    db.read(0).map((r) => r.event),
    ['desktop.startup']
  );
  const report = await bundle(db, { action: 'export', range: 'day' });
  db.close();
  assert.ok(!readFileSync(join(dir, 'history.sqlite')).includes(privateText));
  assert.ok(report);
  const files = unzipSync(report.bytes);
  assert.match(strFromU8(files['events.jsonl']), /desktop.startup/);
  for (const bytes of Object.values(files)) assert.ok(!strFromU8(bytes).includes(privateText));
});

test('Vision diagnostics store and export only the warmup outcome and time', async () => {
  const { record } = await import('#lib/server/diagnostics.ts');
  const { bundle } = await import('#lib/server/diagnostic-export.ts');
  const { unzipSync, strFromU8 } = await import('fflate');
  const db = openHistory(join(root, 'vision'));
  try {
    withHistory(db, () => {
      record('pill.vision', { reason: 'ready', ms: 123 });
      const invalid = { reason: 'failed' as const, ms: 55, text: privateText };
      record('pill.vision', invalid);
    });
    const events = db.read(0).filter((r) => r.event === 'pill.vision');
    assert.equal(events.length, 1);
    assert.ok(!JSON.stringify(events).includes(privateText));
    const report = await bundle(db, { action: 'export', range: 'day' });
    assert.ok(report);
    const files = unzipSync(report.bytes);
    assert.match(strFromU8(files['events.jsonl']), /pill\.vision/);
    for (const bytes of Object.values(files)) assert.ok(!strFromU8(bytes).includes(privateText));
  } finally {
    db.close();
  }
});
