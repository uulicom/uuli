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
