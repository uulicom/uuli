import assert from 'node:assert/strict';
import { test, afterEach } from 'node:test';
import { existsSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { credentialOutput } from '../src/lib/server/credential-output.ts';
import {
  inspectPreview,
  inspectionOptions,
  usePreviewInspectRunner
} from '../src/lib/server/live/preview-inspect.ts';
import { othersReadIn } from '../src/lib/server/live/taint.ts';
import type { LiveTurn } from '../src/lib/server/live/turn.ts';
import type { previewTarget } from '../src/lib/server/live/preview-browser.ts';

afterEach(() => usePreviewInspectRunner());
test('presets, custom viewports, waits and actions are bounded', () => {
  assert.equal(inspectionOptions({}).width, 1280);
  assert.equal(inspectionOptions({ viewport: 'tablet' }).height, 1180);
  assert.equal(inspectionOptions({ viewport: 'mobile' }).width, 390);
  assert.equal(inspectionOptions({ width: 320, height: 1600 }).waitMs, 400);
  for (const bad of [
    { width: 320 },
    { width: 1921, height: 400 },
    { height: 319, width: 400 },
    { waitMs: 5001 },
    { actions: Array(6).fill({ type: 'wait', ms: 0 }) },
    { actions: [{ type: 'click', text: 'a', selector: '#b' }] },
    { actions: [{ type: 'script' }] }
  ])
    assert.throws(() => inspectionOptions(bad));
});
const turn = {
  write: { session: { id: 'session' } },
  signal: new AbortController().signal
} as LiveTurn;
const secret = 'invented' + '-private';
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
  'base64'
);
function fixture() {
  const target = { port: 4321, token: 'original' } as NonNullable<ReturnType<typeof previewTarget>>;
  const info = {
    token: target.token,
    review: false,
    signal: new AbortController().signal,
    overlap: secret.length,
    mask: credentialOutput([secret]).mask
  };
  let approvals = 0;
  return {
    target,
    info,
    approvals: () => approvals,
    deps: {
      previewTarget: () => target,
      previewInspectInfo: () => info,
      previewAllowed: async () => true,
      readyUrl: async () => 'http://127.0.0.1:4321/',
      approveInspection: async () => {
        approvals++;
        return false;
      }
    }
  };
}
test('one verified port, masked untrusted report and no retained image file', async () => {
  const f = fixture();
  let path = '';
  usePreviewInspectRunner(async (req) => {
    assert.deepEqual(req.allowedPorts, [4321]);
    assert.equal(req.url, 'http://127.0.0.1:4321/dashboard');
    path = req.output;
    writeFileSync(path, png);
    return JSON.stringify({ path: '/dashboard', title: secret });
  });
  const got = await inspectPreview(turn, { path: '/dashboard' }, f.deps);
  assert.equal(got.actionOutcome, 'read');
  assert.deepEqual(got.attachmentPng, png);
  assert.ok(othersReadIn(got.lines));
  assert.ok(!JSON.stringify(got).includes(secret));
  assert.match(got.lines[0].passage!.passage, /private\]/);
  assert.ok(!existsSync(dirname(path)));
  assert.equal(f.approvals(), 0);
});
test('external paths, core ports, access loss, unknown ownership and declined reviews never capture', async () => {
  let calls = 0;
  usePreviewInspectRunner(async () => {
    calls++;
    return '';
  });
  for (const path of ['//example.invalid', 'file:///tmp/a', 'http://127.0.0.1:4600/', '/?secret'])
    await inspectPreview(turn, { path }, fixture().deps);
  const f = fixture();
  f.info.review = true;
  await inspectPreview(turn, {}, f.deps);
  assert.equal(f.approvals(), 1);
  f.info.review = false;
  await inspectPreview(turn, {}, { ...f.deps, previewAllowed: async () => false });
  await inspectPreview(turn, {}, { ...f.deps, readyUrl: async () => undefined });
  await inspectPreview(turn, {}, { ...f.deps, readyUrl: async () => 'http://localhost:4321/' });
  f.target.port = 4610;
  await inspectPreview(turn, {}, f.deps);
  assert.equal(calls, 0);
});
test('replacement, corrupt output and helper failure discard all temporary files', async () => {
  for (const reason of ['replacement', 'invalid', 'throw', 'oversize']) {
    const f = fixture();
    let path = '';
    usePreviewInspectRunner(async (req) => {
      path = req.output;
      writeFileSync(
        path,
        reason === 'invalid'
          ? Buffer.alloc(50)
          : reason === 'oversize'
            ? Buffer.alloc(9 << 20)
            : png
      );
      if (reason === 'throw') throw Error(secret);
      if (reason === 'replacement') f.info.token = 'replacement';
      return '{"path":"/"}';
    });
    const got = await inspectPreview(turn, {}, f.deps);
    assert.ok(path && !existsSync(dirname(path)));
    assert.equal(got.attachmentPng, undefined);
    assert.ok(!JSON.stringify(got).includes(secret));
  }
});

test('combined waits include the default and fail before approval', async () => {
  const actions = [
    { type: 'wait' as const, ms: 5000 },
    { type: 'wait' as const, ms: 2600 }
  ];
  assert.equal(inspectionOptions({ actions }).waitMs, 400);
  assert.equal(
    inspectionOptions({ waitMs: 5000, actions: [{ type: 'wait', ms: 3000 }] }).waitMs,
    5000
  );
  assert.throws(
    () => inspectionOptions({ actions: Array(5).fill({ type: 'wait', ms: 5000 }) }),
    /8000 ms/
  );
  const f = fixture();
  f.info.review = true;
  const got = await inspectPreview(turn, { actions, waitMs: 401 }, f.deps);
  assert.equal(got.failed, true);
  assert.match(got.notes.join(' '), /8000 ms/);
  assert.equal(f.approvals(), 0);
  await inspectPreview(turn, { actions }, f.deps);
  assert.equal(f.approvals(), 1);
});

test('mask values crossing every display boundary before trimming the report', async () => {
  const f = fixture();
  usePreviewInspectRunner(async (req) => {
    assert.equal(req.overlap, secret.length);
    assert.ok(!JSON.stringify(req).includes(secret));
    writeFileSync(req.output, png);
    const field = (limit: number) => '/'.padEnd(limit - 10, 'x') + secret;
    // Two earlier matches shrink the output. A partial value wholly in
    // the extra capture span must never move into the displayed text.
    const adjacent = (secret + secret).padEnd(241, 'x') + secret.slice(0, req.overlap - 1);
    return JSON.stringify({
      path: field(512),
      title: field(256),
      events: [
        ['warn', field(240)],
        ['error', adjacent],
        ['page', field(240)],
        ['rejection', field(240)]
      ]
    });
  });
  const got = await inspectPreview(turn, {}, f.deps);
  const report = JSON.parse(got.lines[0].passage!.passage);
  for (const [v, limit] of [
    [report.path, 512],
    [report.title, 256],
    [report.events[0][1], 240],
    [report.events[2][1], 240],
    [report.events[3][1], 240]
  ]) {
    assert.ok(v.length <= limit);
    assert.ok(v.endsWith('[private]'));
    assert.ok(!v.includes('invented'));
  }
  assert.ok(report.events[1][1].startsWith('[private][private]'));
  assert.ok(!JSON.stringify(got).includes('invented'));
});

test('permission or ownership loss before or after capture discards the report and screenshot', async () => {
  for (const change of ['access', 'ownership'] as const) {
    for (const when of ['approval', 'capture'] as const) {
      const f = fixture();
      f.info.review = true;
      let changed = false,
        captures = 0,
        output = '';
      usePreviewInspectRunner(async (req) => {
        captures++;
        output = req.output;
        writeFileSync(output, png);
        changed = true;
        return '{"path":"/","title":"fixture title"}';
      });
      const result = await inspectPreview(
        turn,
        {},
        {
          ...f.deps,
          previewAllowed: async () => !(changed && change === 'access'),
          readyUrl: async () => (changed && change === 'ownership' ? undefined : f.deps.readyUrl()),
          approveInspection: async () => {
            changed = when === 'approval';
            return true;
          }
        }
      );
      assert.equal(captures, when === 'approval' ? 0 : 1);
      assert.equal(result.attachmentPng, undefined);
      assert.deepEqual(result.lines, []);
      assert.match(result.notes.join(' '), /Preview changed/);
      if (output) assert.equal(existsSync(dirname(output)), false);
    }
  }
});
