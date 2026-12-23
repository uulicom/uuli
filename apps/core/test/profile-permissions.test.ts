import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, renameSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';

const root = useThrowawayHome('profile-permissions', { scan: true });
const home = join(root, 'home');
const { POST, _useConnectRunner } = await import('../src/routes/api/connect/+server.ts');
const { GET } = await import('../src/routes/api/sources/+server.ts');
const { profileIssue } = await import('../src/lib/server/profile-permissions.ts');
const url = new URL('http://127.0.0.1:4600/api/connect');
const mode = (dir: string) => statSync(dir).mode & 0o777;

test(
  'discovery and connect never repair implicitly, a deliberate click changes only the verified folder',
  { skip: process.platform === 'win32' },
  async (t) => {
    chmodSync(home, 0o700);
    const bin = join(home, '.local', 'bin');
    mkdirSync(bin, { recursive: true });
    const folder = join(home, '.claude');
    const grok = join(home, '.grok');
    for (const cli of ['claude', 'grok']) {
      writeFileSync(join(bin, cli), '', { mode: 0o755 });
      mkdirSync(join(home, '.' + cli));
      chmodSync(join(home, '.' + cli), 0o775);
    }
    const settings = join(folder, 'settings.json');
    writeFileSync(settings, '{}');
    chmodSync(settings, 0o664);
    const scan = async () => (await GET({ url: new URL('/api/sources?agents', url) })).json();
    const profiles = await scan();
    const entry = profiles.find((p: { cli: string }) => p.cli === 'claude').profiles[0];
    assert.ok(entry.issue.revision);
    assert.equal(entry.connected, false);
    assert.equal(mode(folder), 0o775);
    let calls = 0;
    _useConnectRunner(async () => {
      calls++;
      return { ok: false, out: '' };
    });
    t.after(() => _useConnectRunner(null));
    const post = (dir: string, revision: string, origin = url.origin, cli = 'claude') =>
      POST({
        url,
        request: new Request(url, {
          method: 'POST',
          headers: { origin, 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'repair-profile', cli, profileDir: dir, revision })
        })
      } as never);
    await assert.rejects(post(folder, entry.issue.revision, 'https://example.com'), {
      status: 403
    });
    assert.equal(
      (await (await post(folder, entry.issue.revision, url.origin, 'grok')).json()).ok,
      false
    );
    assert.equal(mode(folder), 0o775);
    assert.equal((await (await post(folder, entry.issue.revision)).json()).ok, true);
    assert.equal(mode(folder), 0o755);
    assert.equal(mode(settings), 0o664);
    assert.equal(mode(grok), 0o775);
    const fresh = (await scan()).find((p: { cli: string }) => p.cli === 'claude').profiles[0];
    assert.equal(fresh.issue, undefined);
    assert.equal(fresh.connected, false);
    assert.equal(calls, 0);
    const old = await profileIssue(home, grok);
    assert.ok(old.revision);
    renameSync(grok, join(home, 'original'));
    mkdirSync(grok);
    chmodSync(grok, 0o775);
    assert.equal((await (await post(grok, old.revision, url.origin, 'grok')).json()).ok, false);
    assert.equal(mode(grok), 0o775);
    const other = join(home, 'other');
    mkdirSync(other);
    chmodSync(other, 0o775);
    const unrelated = await profileIssue(home, other);
    assert.equal((await (await post(other, unrelated.revision!)).json()).ok, false);
    assert.equal(mode(other), 0o775);
    const link = join(home, '.claude-link');
    symlinkSync(other, link);
    assert.equal((await profileIssue(home, link)).revision, undefined);
    chmodSync(other, 0o777);
    assert.equal((await profileIssue(home, other)).revision, undefined);
  }
);
