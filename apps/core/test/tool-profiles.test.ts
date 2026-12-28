import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { useThrowawayHome } from './home.ts';

// Platform discovery caches PATH on first use. Install the fixture before
// importing the registry so this test needs no real provider installation.
useThrowawayHome('tool-profiles');
const home = process.env.HOME!;
const bin = join(home, 'bin');
const dir = join(home, '.claude-work');
mkdirSync(bin);
mkdirSync(dir);
writeFileSync(join(bin, process.platform === 'win32' ? 'claude.exe' : 'claude'), '', {
  mode: 0o700
});
process.env.PATH = bin + delimiter + process.env.PATH;
process.env.UULI_APP = '1';
process.env.VITE_UULI_DESKTOP_DEV = 'daily';
const homes = await import('../src/lib/server/homes.ts');
mock.module('../src/lib/server/homes.ts', { exports: { ...homes, readHome: () => home } });
const { memory } = await import('@uuli/memory');
const { GET, POST } = await import('../src/routes/api/agent-tools/+server.ts');
const { chatPreview } = await import('../src/lib/server/ai/chat-driver.ts');
const { idOf } = await import('../src/lib/server/chat-models.ts');

test('reviewing a secondary profile uses the composer registry and leaves the primary AI alone', async () => {
  const db = await memory();
  const agent = { cli: 'codex' } as const;
  const settings = { agent, aiReadsText: true, sources: {}, folders: [] };
  await db.setSetting('access', settings);
  writeFileSync(join(dir, 'settings.json'), '{}');
  writeFileSync(
    join(dir, '.claude.json'),
    JSON.stringify({ mcpServers: { orchard: { command: process.execPath } } })
  );
  const ai = { cli: 'claude' as const, profileDir: dir };
  const id = idOf(ai);
  const key = 'dev-ai:claude:' + dir;
  const post = (body: unknown) =>
    POST({
      request: new Request('http://localhost/api/agent-tools', {
        method: 'POST',
        body: JSON.stringify(body)
      })
    } as Parameters<typeof POST>[0]);
  const get = async () =>
    (
      await GET({
        url: new URL(
          'http://localhost/api/agent-tools?preview&profiles&profile=' + encodeURIComponent(id)
        )
      } as Parameters<typeof GET>[0])
    ).json();
  const mode = async () => {
    const response = await GET({
      url: new URL('http://localhost/api/agent-tools?autoTools&profile=' + encodeURIComponent(id))
    } as Parameters<typeof GET>[0]);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return response.json();
  };
  await assert.rejects(get(), { status: 409 });
  await assert.rejects(mode(), { status: 409 });
  await db.setSetting(key, true);
  assert.equal(await mode(), null);
  await post({ toolProfile: id, driver: 'claude-sdk', connectors: true });
  const state = await get();
  assert.equal(state.toolProfile, id);
  assert.ok(state.toolProfiles.some((p: { value: string }) => p.value === id));
  assert.equal(state.autoTools, false);
  const auto = { toolProfile: id, driver: 'claude-sdk', autoTools: true };
  await assert.rejects(post({ ...auto, autoTools: 'true' }), { status: 403 });
  assert.deepEqual(await mode(), { ...auto, autoTools: false });
  await post(auto);
  assert.deepEqual(await mode(), auto);
  assert.equal((await get()).autoTools, true);
  assert.equal((await chatPreview(agent))?.autoTools, undefined);
  const program = state.programs[0].id;
  await post({ toolProfile: id, program, enableProgram: true });
  assert.equal((await get()).programs[0].enabled, true);
  assert.equal((await chatPreview(agent))?.localPrograms, undefined);
  assert.deepEqual(await db.getSetting('access'), settings);
  await post({ toolProfile: id, program, enableProgram: false });
  assert.equal((await get()).programs[0].enabled, false);
  await post({ toolProfile: id, driver: 'claude-sdk', connectors: false });
  assert.equal(await mode(), null);
  await post({ toolProfile: id, driver: 'claude-sdk', connectors: true });
  assert.equal((await get()).autoTools, false);
  await db.setSetting(key, false);
  await assert.rejects(post({ toolProfile: id, program, enableProgram: true }), { status: 409 });
});
