import assert from 'node:assert/strict';
import { existsSync, globSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Handle } from '@sveltejs/kit/hooks';
import type { DefenderReport } from '#lib/server/defender.ts';
import { previewPort, previewProfile, seedPreview } from '../scripts/dev-preview.ts';
import { useThrowawayHome } from './home.ts';

const scratch = useThrowawayHome('dev-preview', { tmp: true, closeMemory: false });
const core = join(import.meta.dirname, '..');

test('the preview respects the allocated port and rejects invalid overrides', () => {
  assert.equal(previewPort('49212'), 49212);
  for (const port of ['0', '80', '65536', '-1', '', '4600 --host', '1e4'])
    assert.throws(() => previewPort(port));
});

test('independent profiles remove only their own files', (t) => {
  const one = previewProfile(4689);
  const two = previewProfile(4690);
  t.after(one.remove);
  t.after(two.remove);
  assert.notEqual(one.root, two.root);
  if (process.platform !== 'win32') assert.equal(statSync(one.root).mode & 0o077, 0);
  const other = join(two.root, 'untouched');
  writeFileSync(other, 'sample');
  one.remove();
  assert.ok(!existsSync(one.root));
  assert.equal(readFileSync(other, 'utf8'), 'sample');
});

function request(id: string, method = 'GET'): Parameters<Handle>[0] {
  const url = new URL(id, 'http://127.0.0.1:4689');
  return {
    event: {
      route: { id },
      url,
      request: new Request(url, { method, headers: { host: url.host } }),
      cookies: { get: () => undefined }
    },
    resolve: () => assert.fail('Reached a live handler')
  } as unknown as Parameters<Handle>[0];
}

test('the scratch seed supplies Defender without collection, providers or host actions', async () => {
  const before = { ...process.env };
  const profile = previewProfile(4689);
  try {
    Object.assign(process.env, {
      UULI_APP: '1',
      VITE_UULI_DESKTOP_DEV: 'daily',
      UULI_RESOURCES: scratch,
      UULI_NO_WATCH: '0',
      UULI_DB: 'postgres',
      CLAUDE_CONFIG_DIR: scratch,
      CODEX_HOME: scratch,
      SSH_AUTH_SOCK: scratch
    });
    await seedPreview(profile);
    assert.equal(process.env.HOME, join(profile.root, 'home'));
    assert.equal(process.env.UULI_HOME, join(profile.root, 'uuli'));
    assert.equal(process.env.UULI_SCAN_HOME, process.env.HOME);
    assert.ok(!existsSync(join(profile.root, 'uuli', 'claude-priya')));
    assert.ok(!existsSync(join(profile.root, 'uuli', 'demo-home')));
    assert.equal(process.env.UULI_SANDBOX, '1');
    assert.equal(process.env.UULI_NO_WATCH, '1');
    assert.equal(process.env.HOST, '127.0.0.1');
    assert.equal(process.env.PATH, '');
    for (const key of [
      'UULI_APP',
      'VITE_UULI_DESKTOP_DEV',
      'UULI_RESOURCES',
      'CLAUDE_CONFIG_DIR',
      'CODEX_HOME',
      'SSH_AUTH_SOCK'
    ])
      assert.equal(process.env[key], undefined);

    const { memory, memoryEngine } = await import('@uuli/memory');
    const { readHome, isLiveScratchCopy, isScratchCopy } = await import('#lib/server/homes.ts');
    assert.equal(readHome(), process.env.HOME);
    assert.ok(isScratchCopy() && !isLiveScratchCopy());
    assert.equal(memoryEngine(), 'pglite');
    const mem = await memory();
    assert.deepEqual(await mem.getSetting('access'), {
      sources: {},
      folders: [],
      privateMode: true
    });
    assert.equal((await mem.getSetting<{ on: boolean }>('watch'))?.on, false);
    const { GET } = await import('../src/routes/api/keepers/order/+server.ts');
    const { open } = await (await GET()).json();
    assert.ok(open.some((row: { kind: string }) => row.kind === 'scam'));

    // Node tests suppress printing the normal random local sign-in link.
    process.env.NODE_TEST_CONTEXT = before.NODE_TEST_CONTEXT;
    const { preview, handle } = await import('../scripts/preview-hooks.server.ts');
    assert.equal((await handle(request('/api/defender'))).status, 403, 'outside Vite dev');
    const { handle: locked } = await import('../src/hooks.server.ts');
    assert.equal((await locked(request('/defender'))).status, 401);
    assert.equal((await locked(request('/api/defender'))).status, 401);
    const watch = await import('../src/routes/api/watch/+server.ts');
    const state = await (await watch.GET()).json();
    assert.equal(state.collecting, false);
    assert.equal(state.aiSort, false);
    assert.equal(state.messages, false);
    assert.equal(state.calendar, false);
    const response = await preview(request('/api/defender'));
    const report: DefenderReport = await response.json();
    assert.equal(response.headers.get('cache-control'), 'no-store');
    for (const level of ['bad', 'warn', 'info', 'good'] as const) {
      assert.ok(report.score[level] > 0);
      assert.equal(report.score[level], report.findings.filter((f) => f.level === level).length);
    }
    assert.ok(report.findings.every((f) => !f.pane && f.firewall !== 'off'));
    assert.ok((await (await preview(request('/api/platform'))).json()).sample);
    for (const path of ['/api/defender', '/api/watch', '/api/run', '/api/chats', '/mcp'])
      assert.equal((await preview(request(path, 'POST'))).status, 403);
    for (const path of ['/api/people', '/api/connections', '/api/agents', '/mcp', '/api/new'])
      assert.equal((await preview(request(path))).status, 403);
  } finally {
    try {
      await (await import('@uuli/memory')).closeMemoryIfOpen();
    } finally {
      for (const key of Object.keys(process.env)) delete process.env[key];
      Object.assign(process.env, before);
      profile.remove();
    }
  }
  assert.ok(!existsSync(profile.root));
});

test('only the explicit dev script selects preview fixtures', () => {
  const manifest = JSON.parse(readFileSync(join(core, 'package.json'), 'utf8'));
  const root = JSON.parse(readFileSync(join(core, '../../package.json'), 'utf8'));
  assert.equal(root.scripts['dev:preview'], 'cd apps/core && node scripts/dev-preview.ts');
  assert.equal(manifest.scripts['dev:preview'], undefined);
  assert.equal(manifest.scripts.build, 'vite build');
  for (const file of [
    'vite.config.ts',
    ...globSync('src/**/*.{ts,js,svelte}', { cwd: core }),
    ...globSync('build/**/*.{js,html}', { cwd: core })
  ])
    assert.doesNotMatch(
      readFileSync(join(core, file), 'utf8'),
      /preview-hooks\.server|scripts\/dev-preview|The sample Mac stays unlocked after sleep/,
      file
    );
});
