import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { mock, test } from 'node:test';
import { useThrowawayHome } from './home.ts';
import type { ChatChoice, ModeScope } from '#lib/chats/models.ts';

const home = join(useThrowawayHome('chat-offers', { scan: true }), 'home');
const bin = join(home, 'bin');
mkdirSync(bin);
writeFileSync(join(bin, 'codex'), '', { mode: 0o700 });
process.env.PATH = bin + delimiter + process.env.PATH;
const mac = await import('#lib/server/live/mac-command.ts');
let available = true;
mock.module('#lib/server/live/mac-command.ts', {
  exports: { ...mac, macCommandsAvailable: () => available }
});
await import('./no-codex-system-files.ts');
const { memory } = await import('@uuli/memory');
const { chatChoiceKey, idOf } = await import('#lib/server/chat-models.ts');
const { createFolder } = await import('#lib/server/chat-folders.ts');
const { saveDefaults, isolationKey, workDefault } = await import('#lib/server/folder-defaults.ts');
const { prepareAutoProject, modeScope } = await import('#lib/server/live/mode.ts');
const { developerChat } = await import('#lib/server/live/developer-chat.ts');
const { stopSession, offersOf } = await import('#lib/server/live/session.ts');
const { GET } = await import('../src/routes/api/chat-models/+server.ts');
const { POST } = await import('../src/routes/api/chats/+server.ts');

const mem = await memory();
const agent = { cli: 'codex' as const, profileDir: join(home, '.codex') };
mkdirSync(agent.profileDir);
writeFileSync(join(agent.profileDir, 'config.toml'), '');
const profile = idOf(agent);
const choice = { profile, mode: 'auto' };
const access = {
  agent,
  liveReads: true,
  liveWrites: true,
  liveInstalls: true,
  aiReadsText: true,
  sources: {},
  folders: []
};
const grant = { connections: [] };
const saved = (id: string) => mem.getSetting<ChatChoice>(chatChoiceKey(id));
async function scope(folder: string): Promise<ModeScope> {
  const url = new URL(
    'http://localhost/api/chat-models?scope=1&folder=' + encodeURIComponent(folder)
  );
  const response = await GET({ url } as Parameters<typeof GET>[0]);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return response.json();
}
async function post(body: unknown): Promise<string> {
  const request = new Request('http://localhost/api/chats', {
    method: 'POST',
    body: JSON.stringify(body)
  });
  const response = await POST({ request } as Parameters<typeof POST>[0]);
  return (await response.json()).chat.id;
}
async function fixture(name: string) {
  await mem.setSetting('access', access);
  const folder = (await createFolder(name))!.id;
  const source = join(home, name);
  mkdirSync(source);
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', source, '-c', 'core.hooksPath=/dev/null', ...args]);
  git('init', '-b', 'main');
  git(
    '-c',
    'user.name=Orchard',
    '-c',
    'user.email=orchard@example.invalid',
    'commit',
    '--no-gpg-sign',
    '--allow-empty',
    '-m',
    'Base'
  );
  return { folder, source, project: '~/' + name };
}

test('folder review follows the effective isolation and live access settings', async () => {
  const { folder, project } = await fixture('Orchard');
  await assert.rejects(scope('missing'), { status: 404 });
  await assert.rejects(scope(''), { status: 404 });
  await saveDefaults(folder, { project });
  assert.deepEqual(await scope(folder), { downloads: true });
  await mem.setSetting(workDefault, true);
  const reviewed = await scope(folder);
  assert.deepEqual(reviewed, { project, downloads: true });
  const chat = await post({ folder, choice: { ...choice, autoProject: '~/Other' }, reviewed });
  assert.deepEqual(await saved(chat), { ...choice, autoProject: project });
  assert.deepEqual(reviewed, await modeScope(chat));
  await saveDefaults(folder, { project, isolated: false });
  assert.deepEqual(await scope(folder), { downloads: true });
  const unapproved = await post({ folder, choice, reviewed: await scope(folder) });
  assert.deepEqual(await saved(unapproved), choice);
  await mem.setSetting(workDefault, false);
  await saveDefaults(folder, { project, isolated: true });
  for (const change of [{ liveWrites: false }, { liveReads: false }, { privateMode: true }]) {
    await mem.setSetting('access', { ...access, ...change });
    assert.deepEqual(await scope(folder), { downloads: true });
  }
});

test('direct review requires a current folder grant and respects nested overrides', async () => {
  const { folder, project, source } = await fixture('Harvest');
  const child = (await createFolder('Fruit', folder))!.id;
  await saveDefaults(folder, { project, choice, isolated: false }, undefined, grant);
  const reviewed = await scope(child);
  assert.deepEqual(reviewed, { project, downloads: true, direct: true });
  const chat = await post({ folder: child, choice, reviewed });
  assert.deepEqual(await saved(chat), { ...choice, autoProject: project });
  assert.deepEqual(await modeScope(chat), reviewed);
  const session = await prepareAutoProject(
    chat,
    'Build a map',
    agent,
    project,
    AbortSignal.timeout(5000)
  );
  assert.ok(session?.directDeveloper);
  assert.equal(session.folder, realpathSync(source));
  stopSession(chat);
  available = false;
  assert.deepEqual(await scope(child), { downloads: true });
  available = true;
  mkdirSync(join(home, 'Other'));
  for (const override of [
    { inheritDeveloper: false },
    { isolated: true },
    { project: '~/Other' }
  ]) {
    await saveDefaults(child, override);
    assert.deepEqual(await scope(child), { downloads: true });
  }
  await saveDefaults(child, {});
  renameSync(source, source + 'Old');
  mkdirSync(source);
  assert.deepEqual(await scope(child), { downloads: true });
  await assert.rejects(post({ folder: child, choice, reviewed }), { status: 409 });
});

test('unreviewed Auto ignores supplied projects and existing inheritance remains intact', async () => {
  const { folder, project } = await fixture('Plots');
  await saveDefaults(folder, { project, choice, isolated: true }, undefined, grant);
  const id = await post({ folder, choice: { ...choice, autoProject: project } });
  assert.deepEqual(await saved(id), choice);
  const plan = { profile, mode: 'plan' };
  assert.deepEqual(await saved(await post({ folder, choice: plan })), plan);
  for (const body of [{ folder }, { folder, choice: { profile } }])
    assert.deepEqual(await saved(await post(body)), { ...choice, autoProject: project });
});

test('stale and malformed reviews cannot insert a chat', async () => {
  const { folder, project } = await fixture('Apples');
  await saveDefaults(folder, { project, isolated: true });
  const reviewed = await scope(folder);
  const count = async () =>
    (await mem.db.query('select id from chats where folder_id=$1', [folder])).rows.length;
  for (const change of [
    { session: 'other' },
    { direct: true },
    { downloads: false },
    { project: '~/Elsewhere' }
  ])
    await assert.rejects(post({ folder, choice, reviewed: { ...reviewed, ...change } }), {
      status: 409
    });
  await assert.rejects(post({ folder, choice, reviewed: { ...reviewed, direct: 'false' } }), {
    status: 400
  });
  await mem.setSetting('access', { ...access, liveInstalls: false });
  await assert.rejects(post({ folder, choice, reviewed }), { status: 409 });
  await mem.setSetting('access', access);
  await saveDefaults(folder, { project, choice, isolated: false }, undefined, grant);
  await assert.rejects(post({ folder, choice, reviewed }), { status: 409 });
  assert.equal(await count(), 0);
});

test(
  'nine reviewed offers prepare separate Developer Mode worktrees on their opening turns',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const { folder, project } = await fixture('Pears');
    await saveDefaults(folder, { project, choice, isolated: true }, undefined, grant);
    const parent = await post({ folder });
    const chatOffers = Array.from({ length: 9 }, (_, index) => ({
      title: 'Plot ' + index,
      prompt: 'Build a map for plot ' + index,
      provider: 'codex'
    }));
    await mem.db.query(
      "insert into chat_messages (id,chat_id,role,text,trail) values ('plots',$1,'uuli','',$2::jsonb)",
      [parent, JSON.stringify({ chatOffers })]
    );
    const reviewed = await scope(folder);
    assert.deepEqual(reviewed, { project, downloads: true });
    const chats: string[] = [];
    t.after(() => {
      for (const chat of chats) stopSession(chat);
    });
    for (const index of chatOffers.keys()) {
      const offer = { chat: parent, line: 'plots', index };
      if (!index)
        await assert.rejects(
          post({ folder, choice, offer, reviewed: { ...reviewed, downloads: false } }),
          { status: 409 }
        );
      chats.push(await post({ folder, choice, offer, reviewed }));
    }
    const trees = await Promise.all(
      chats.map(async (chat, index) => {
        const pick = await saved(chat);
        assert.deepEqual(pick, { ...choice, autoProject: project });
        assert.equal(await mem.getSetting(isolationKey(chat)), true);
        const session = await prepareAutoProject(
          chat,
          chatOffers[index].prompt,
          agent,
          pick?.autoProject,
          t.signal
        );
        assert.ok(session?.worktree);
        assert.deepEqual(offersOf(chat), []);
        assert.equal((await developerChat(chat, agent, 'auto'))?.saved?.scope, 'folder');
        return session.worktree;
      })
    );
    assert.equal(new Set(trees.map((tree) => tree.folder)).size, 9);
    assert.equal(new Set(trees.map((tree) => tree.branch)).size, 9);
  }
);
