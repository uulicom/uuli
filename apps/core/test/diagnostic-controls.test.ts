import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  changeDiagnostics,
  customRange,
  unavailable
} from '../src/lib/settings/diagnostic-export.ts';
import { fieldValue } from '../src/lib/keepers/custom-due.ts';

test('the custom range includes the last local minute and stays within the past week', () => {
  const now = new Date(2026, 11, 15, 13, 17, 25).getTime();
  const date = (minutes: number) => fieldValue(new Date(now + minutes * 60000));
  const earliest = -7 * 24 * 60;
  assert.deepEqual(customRange(date(earliest), date(0), now), {
    range: 'custom',
    from: now + earliest * 60000,
    to: now
  });
  const start = now - 85000;
  assert.deepEqual(customRange(date(-1), date(-1), now), {
    range: 'custom',
    from: start,
    to: start + 59999
  });
  assert.equal(customRange('', date(0), now), null);
  assert.equal(customRange(date(0), date(-1), now), null);
  assert.equal(customRange(date(-1), date(1), now), null);
  assert.equal(customRange(date(earliest - 1), date(0), now), null);
});

test('incident export sends only a request ID to the local core and handles refusal', async (t) => {
  const request = '192077f4-8145-4367-8ef4-e39a97343556';
  const action = { action: 'export', range: 'incident', request } as const;
  const sent: unknown[] = [];
  const post = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    sent.push([url, init.method, JSON.parse(String(init.body))]);
    return Response.json({ ok: true, file: 'report.zip' });
  });
  assert.match(await changeDiagnostics(action), /report.zip in Downloads/);
  assert.deepEqual(sent, [['/api/diagnostics', 'POST', action]]);
  post.mock.mockImplementation(async () =>
    Response.json({ ok: false, reason: 'empty' }, { status: 404 })
  );
  assert.match(await changeDiagnostics(action), /no longer/);
  assert.match(
    await changeDiagnostics({ action: 'export', range: 'week' }),
    /different time range/
  );
  post.mock.mockImplementation(async () =>
    Response.json({ ok: false, reason: 'write' }, { status: 500 })
  );
  assert.match(await changeDiagnostics(action), /Downloads/);
  post.mock.mockImplementation(async () => {
    throw Error('private text');
  });
  assert.equal(await changeDiagnostics({ action: 'clear' }), unavailable);
});
