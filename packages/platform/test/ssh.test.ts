import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitKeyscanUnder, needsGitKeyscan, openSSH, sshEnvironment } from '../src/ssh.ts';

test('only Windows SSH inherits the required system data folder, keeping unrelated variables private', () => {
  const source = {
    ProgramData: 'C:\\ProgramData',
    CHAT_TOKEN: 'fixture',
    SSH_ASKPASS: 'other.exe'
  };
  assert.deepEqual(sshEnvironment(source, 'win32'), {
    ProgramData: source.ProgramData,
    SSH_ASKPASS_REQUIRE: 'never'
  });
  for (const os of ['darwin', 'linux'] as const)
    assert.deepEqual(sshEnvironment(source, os), { SSH_ASKPASS_REQUIRE: 'never' });
});

test('only a Windows scanner negotiation error with no key can use the Git scanner', () => {
  const fail = {
    code: 1,
    stdout: '',
    stderr:
      '# 192.0.2.1:22 SSH-2.0-OpenSSH_9.6p1\r\nchoose_kex: unsupported KEX method sntrup761x25519-sha512@openssh.com\r\n'
  };
  assert.equal(needsGitKeyscan(fail, 'win32'), true);
  assert.equal(needsGitKeyscan(fail, 'linux'), false);
  assert.equal(needsGitKeyscan(fail, 'darwin'), false);
  for (const change of [
    { code: 0 },
    { code: 255 },
    { stdout: 'partial' },
    { stderr: 'Host key changed.' },
    { stderr: 'Timeout' },
    { stderr: '# remote banner ' + fail.stderr.split('\r\n')[1] }
  ]) {
    assert.equal(needsGitKeyscan({ ...fail, ...change }, 'win32'), false);
  }
  if (process.platform !== 'win32')
    assert.throws(() => openSSH('git-ssh-keyscan', []), /Remote hosts unavailable/);
});

test('only the Git installation scanner is eligible, never a redirected directory', (t) => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'ssh scanner ')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, 'Git', 'usr', 'bin');
  const file = join(bin, 'ssh-keyscan.exe');
  assert.equal(gitKeyscanUnder(root), null);
  mkdirSync(bin, { recursive: true });
  writeFileSync(file, 'fixture');
  assert.equal(gitKeyscanUnder(root), file);
  const redirected = join(root, 'other');
  mkdirSync(redirected);
  symlinkSync(join(root, 'Git'), join(redirected, 'Git'), 'junction');
  assert.equal(gitKeyscanUnder(redirected), null);
});
