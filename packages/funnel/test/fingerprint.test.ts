import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RawItem } from '@uuli/contract';
import { diff, fingerprint, itemId } from '../src/fingerprint.ts';

const base: RawItem = {
  source: 'git',
  kind: 'repo',
  key: '~/code/alpha',
  label: 'alpha',
  text: 'alpha: 3 commits.',
  weight: 3,
  facts: { commits90d: 3, lastCommit: '2026-11-17' }
};

test('itemId is stable, short hex, and depends on source, kind and key only', () => {
  const id = itemId(base);
  assert.match(id, /^[0-9a-f]{16}$/);
  const renamed: RawItem = { ...base, label: 'renamed', weight: 99 };
  assert.equal(itemId(renamed), id);
  assert.notEqual(itemId({ ...base, key: '~/code/beta' }), id);
  assert.notEqual(itemId({ ...base, kind: 'other' }), id);
});

test('fingerprint changes with weight, date or facts, never with the order of the facts', () => {
  const fp = fingerprint(base);
  assert.equal(fingerprint({ ...base, facts: { lastCommit: '2026-11-17', commits90d: 3 } }), fp);
  assert.notEqual(fingerprint({ ...base, weight: 4 }), fp);
  assert.notEqual(fingerprint({ ...base, at: '2026-11-18T00:00:00.000Z' }), fp);
  assert.notEqual(fingerprint({ ...base, facts: { commits90d: 4, lastCommit: '2026-11-17' } }), fp);
});

test('a renamed item and one whose text changed are changed, not unchanged', () => {
  const renamed = { ...base, label: 'alpha-renamed' };
  const retold = { ...base, key: '~/code/beta', text: 'beta: 3 commits, all this week.' };
  const before = { ...base, key: '~/code/beta' };
  assert.notEqual(fingerprint(renamed), fingerprint(base));
  assert.notEqual(fingerprint(retold), fingerprint(before));
  const previous = new Map([
    [itemId(base), fingerprint(base)],
    [itemId(before), fingerprint(before)]
  ]);
  const d = diff(previous, [renamed, retold]);
  assert.deepEqual(d.changed, [itemId(base), itemId(before)]);
  assert.deepEqual(d.unchanged, []);
});

test('diff sorts ids into added, changed, unchanged and removed', () => {
  const same = { ...base, key: '~/code/same' };
  const gone = { ...base, key: '~/code/gone' };
  const previous = new Map([
    [itemId(base), fingerprint(base)],
    [itemId(same), fingerprint(same)],
    [itemId(gone), fingerprint(gone)]
  ]);
  const fresh = { ...base, key: '~/code/fresh' };
  const changed = { ...base, weight: 10 };
  const d = diff(previous, [changed, same, fresh, same]);
  assert.deepEqual(d.added, [itemId(fresh)]);
  assert.deepEqual(d.changed, [itemId(base)]);
  assert.deepEqual(d.unchanged, [itemId(same)]);
  assert.deepEqual(d.removed, [itemId(gone)]);
});

// This file loads nothing from the platform before this test mocks it, so the look for AI logins
// below gets the mocked platform and the test holds on any machine, with an AI app or none.
test('the look for AI logins starts no AI app in a sandbox, and asks each its version outside one', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'uuli-agents-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const markers = [
    ['.claude', 'settings.json'],
    ['.claude-work', 'settings.json'],
    ['.codex', 'config.toml']
  ];
  for (const [folder, marker] of markers) {
    mkdirSync(join(home, folder));
    writeFileSync(join(home, folder, marker), '{}');
  }
  // Each app is always found at a path that holds nothing, and every start is noted and answered
  // here, so no program runs whatever the guard does.
  const bin = join(home, 'bin');
  let sandboxed = true;
  const starts: string[][] = [];
  const platform = await import('@uuli/platform');
  t.mock.module('@uuli/platform', {
    exports: {
      ...platform,
      isSandboxed: () => sandboxed,
      pathDirs: async () => [bin],
      findTool: (name: string) => ({ file: join(bin, name), args: [] }),
      run: async (file: string, args: string[]) => {
        starts.push([file, ...args]);
        const version = file.endsWith('claude') ? '2.1.0 (Claude Code)' : 'codex-cli 0.1.0';
        return { ok: true, stdout: version, stderr: '', code: 0, timedOut: false };
      }
    }
  });
  const { detectAgents } = await import('../src/agents-detect.ts');
  const look = async () => {
    starts.length = 0;
    const agents = await detectAgents({ home });
    return (cli: string) => agents.find((a) => a.cli === cli);
  };

  await t.test(
    'in a sandbox each app is found and its logins listed, and none is started',
    async () => {
      sandboxed = true;
      const found = await look();
      assert.deepEqual(starts, [], 'no AI app was started');
      for (const cli of ['claude', 'codex']) {
        assert.equal(found(cli)?.path, join(bin, cli));
        assert.equal(found(cli)?.version, null);
      }
      assert.deepEqual(found('claude')?.profiles, [
        { dir: join(home, '.claude'), label: 'Default', account: null },
        { dir: join(home, '.claude-work'), label: 'work', account: null }
      ]);
      assert.deepEqual(found('codex')?.profiles, [
        { dir: join(home, '.codex'), label: 'Default', account: null }
      ]);
    }
  );

  await t.test('the welcome finds profile folders without starting either app', async () => {
    sandboxed = false;
    starts.length = 0;
    const agents = await detectAgents({ home, foldersOnly: true });
    assert.deepEqual(starts, []);
    assert.equal(
      agents.find((a) => a.cli === 'grok')?.path,
      ['darwin', 'linux'].includes(platform.os) ? join(bin, 'grok') : undefined
    );
    assert.deepEqual(
      agents.find((a) => a.cli === 'claude')?.profiles.map((p) => p.dir),
      [join(home, '.claude'), join(home, '.claude-work')]
    );
  });

  await t.test('outside a sandbox each app is asked its version, as before', async () => {
    sandboxed = false;
    const found = await look();
    for (const cli of ['claude', 'codex'])
      assert.ok(
        starts.some(([file, arg]) => file === join(bin, cli) && arg === '--version'),
        `${cli} was asked its version`
      );
    assert.equal(found('claude')?.version, '2.1.0');
    assert.equal(found('codex')?.version, '0.1.0');
  });
});
