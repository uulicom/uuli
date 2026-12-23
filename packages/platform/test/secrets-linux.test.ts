import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RunResult } from '../src/exec.ts';
import { linuxSecrets } from '../src/actions/secrets-linux.ts';

const id = { service: 'ai.uuli.example', account: 'sample', label: 'Example' };

test('the Secret Service receives values only over stdin and preserves whitespace', async () => {
  const value = 'test value  ';
  const saved = linuxSecrets(async (program, args, opts) => {
    assert.equal(program, '/usr/bin/secret-tool');
    assert.ok(!args.some((s) => s.includes(value)));
    assert.deepEqual(args.slice(-5), [
      '--',
      'uuli-service',
      id.service,
      'uuli-account',
      id.account
    ]);
    assert.equal(opts?.input, args[0] === 'store' ? value : undefined);
    return {
      ok: true,
      stdout: args[0] === 'lookup' ? value : '',
      stderr: '',
      code: 0,
      timedOut: false
    };
  });
  assert.ok(await saved.saveSecret(id, value));
  assert.equal(await saved.readSecret(id, true), value);
  assert.ok(await saved.deleteSecret(id));
  assert.equal(await saved.saveSecret(id, ''), false);
});

test('an unavailable or locked keyring never looks empty on a strict read', async () => {
  const missing: RunResult = { ok: false, code: 1, stdout: '', stderr: '', timedOut: false };
  assert.equal(await linuxSecrets(async () => missing).readSecret(id, true), null);
  for (const warning of [
    { code: null },
    { timedOut: true },
    { stderr: 'unavailable' },
    { code: 2 }
  ]) {
    const store = linuxSecrets(async () => ({ ...missing, ...warning }));
    assert.equal(await store.readSecret(id), null);
    await assert.rejects(store.readSecret(id, true), /keyring/);
  }
});
