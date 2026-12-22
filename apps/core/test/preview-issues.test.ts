import assert from 'node:assert/strict';
import test from 'node:test';
import { previewAdvice, previewEvidence } from '../src/lib/server/live/preview-issues.ts';

test('recognizes a temporary directory denial across chunks and keeps it ahead of teardown noise', () => {
  const e = previewEvidence();
  e.observe('Error ENOTFOUND private.invalid\n');
  e.observe("EPERM: operation not permitted, mkdir '/tm");
  e.observe("p/private-value/child'\n");
  e.observe('permission denied\n'.repeat(20000));
  assert.equal(e.issue(), 'temporary');
  const text = previewAdvice(e.issue()!, false);
  assert.match(text, /TMPDIR/);
  assert.doesNotMatch(text, /private|child\x27|invalid/);
});
test('distinguishes a failed plugin from a later runtime error, without sending its URL', () => {
  const e = previewEvidence();
  e.observe(
    'PluginImportError: https://private.invalid/key\nTypeError: private-value is not a function'
  );
  assert.equal(e.issue(), 'plugin');
  assert.match(previewAdvice(e.issue()!, false), /offline/);
  assert.doesNotMatch(previewAdvice(e.issue()!, true), /private|invalid|offline/);
  assert.equal(previewEvidence().issue(), undefined);
});
test('bind, port, permissions and missing dependency failures have distinct advice', () => {
  for (const [message, issue] of [
    ['listen EPERM', 'bind'],
    ['EADDRINUSE', 'occupied'],
    ['Plugin: vite:command-lock', 'lock'],
    ['Found another Vite dev process for this project at http://127.0.0.1:4638/', 'lock'],
    ['Port \x1b[31m4620\x1b[0m is already in use', 'occupied'],
    ['EACCES', 'access'],
    ['MODULE_NOT_FOUND', 'missing-command']
  ]) {
    const e = previewEvidence();
    e.observe(message);
    assert.equal(e.issue(), issue);
  }
});

test('server tails withhold partial matches, mask across chunks and trim long builds', async () => {
  const { previewLog } = await import('../src/lib/server/live/preview-log.ts');
  const log = previewLog(['demo-key']);
  log.observe('one\\n'.repeat(400) + 'failure demo-');
  assert.doesNotMatch(log.read(), /demo-/);
  log.observe('key near file.ts');
  assert.match(log.read(), /failure \[private\] near file.ts/);
  log.observe('x'.repeat(50_000) + 'demo-key' + 'a'.repeat(32765));
  assert.doesNotMatch(log.read(), /key/);
  assert.match(log.read(), /Earlier output trimmed/);
  log.observe('\n'.repeat(500) + 'last');
  assert.ok(log.read().split('\n').length <= 301);
});

test('local output retains 2000 colored lines, with secrets masked and tool context bounded', async () => {
  const { previewLog } = await import('../src/lib/server/live/preview-log.ts');
  const log = previewLog(['sample-secret']);
  for (let i = 0; i < 2050; i++) log.observe('line ' + i + '\n');
  log.observe('\x1b[31mfailed sample-');
  assert.doesNotMatch(log.snapshot().text, /sample-/);
  log.observe('secret\x1b[0m\x1b[2J\n');
  log.finish();
  const { text, offset } = log.snapshot();
  assert.equal(offset, 51);
  assert.equal(text.split('\n').length, 2000);
  assert.ok(text.startsWith('line 51\n'));
  assert.ok(text.endsWith('\x1b[31mfailed [private]\x1b[0m'));
  assert.doesNotMatch(log.read(), /\x1b|secret/);
  assert.ok(log.read().length < 33 * 1024);
});
