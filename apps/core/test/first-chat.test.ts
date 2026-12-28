import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { existsSync, writeFileSync, realpathSync, mkdirSync, renameSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { useThrowawayHome } from './home.ts';

const home = realpathSync(join(useThrowawayHome('first-chat', { scan: true }), 'home'));
process.env.UULI_SCAN_HOME = home;
const bin = join(home, 'bin');
mkdirSync(bin);
writeFileSync(join(bin, 'codex'), '', { mode: 0o700 });
process.env.PATH = bin + delimiter + process.env.PATH;
mkdirSync(join(home, '.codex'), { mode: 0o700 });
writeFileSync(join(home, '.codex', 'config.toml'), '');
const mac = await import('#lib/server/live/mac-command.ts');
mock.module('#lib/server/live/mac-command.ts', {
  exports: { ...mac, macCommandsAvailable: () => true }
});
const { memory } = await import('@uuli/memory');
const { createChat } = await import('#lib/server/chats.ts');
const { createFolder } = await import('#lib/server/chat-folders.ts');
const { chatChoiceKey, idOf } = await import('#lib/server/chat-models.ts');
const { folderDefaults, projectKey, isolationKey, saveDefaults, developerFolder } =
  await import('#lib/server/folder-defaults.ts');
const { firstChatSetup, setupFirstChat } = await import('#lib/server/first-chat.ts');
const mem = await memory();
const agent = { cli: 'codex' as const };
const access = {
  agent,
  liveReads: true,
  liveWrites: true,
  aiReadsText: true,
  folders: [],
  sources: {}
};
await mem.setSetting('access', access);
async function first(name: string) {
  const folder = (await createFolder(name))!.id;
  const { id: chat } = await createChat({ folder });
  const review = () => firstChatSetup(folder, chat);
  const create = () => setupFirstChat(folder, { setupChat: chat, action: 'create', name });
  return { chat, folder, review, create };
}

test('creating a project and enabling Auto are separate decisions for this chat and future chats', async () => {
  const { folder, chat, review, create } = await first('Peony garden');
  assert.deepEqual(await review(), { canEnable: true });
  const project = '~/Uuli/Projects/peony-garden';
  assert.equal(existsSync(join(home, 'Uuli/Projects/peony-garden')), false);
  await assert.rejects(setupFirstChat(folder, { setupChat: chat, action: 'enable' }));
  await create();
  assert.deepEqual(await folderDefaults(folder), { project, isolated: true });
  assert.equal(await mem.getSetting(projectKey(chat)), project);
  assert.equal(await mem.getSetting(isolationKey(chat)), true);
  assert.ok(!(await mem.getSetting(chatChoiceKey(chat))));
  const approval = { ...(await review()), setupChat: chat, action: 'enable' };
  await assert.rejects(setupFirstChat(folder, { ...approval, identity: 'stale' }));
  assert.ok(!(await folderDefaults(folder)).developer);
  await setupFirstChat(folder, approval);
  assert.equal((await folderDefaults(folder)).developer?.scope, 'folder');
  assert.equal(await review(), null);
  await assert.rejects(setupFirstChat(folder, approval));
  const next = await createChat({ folder });
  for (const id of [chat, next.id]) {
    assert.equal(await mem.getSetting(projectKey(id)), project);
    const trusted = await developerFolder(
      id,
      idOf(agent),
      join(home, 'Uuli/Projects/peony-garden')
    );
    assert.equal(trusted?.saved?.scope, 'folder');
    assert.deepEqual(await mem.getSetting(chatChoiceKey(id)), {
      profile: idOf(agent),
      mode: 'auto',
      autoProject: project
    });
  }
  const { startAuto } = await import('#lib/server/live/mode.ts');
  const { stopSession, sessionOf } = await import('#lib/server/live/session.ts');
  const path = join(home, 'Uuli/Projects/peony-garden');
  const copies = new Set<string>();
  try {
    for (const id of [chat, next.id]) {
      const session = await startAuto(id, path, agent, project, new AbortController().signal, true);
      assert.ok(session?.worktree);
      assert.equal(sessionOf(id)?.preset?.mode, 'auto');
      assert.notEqual(session.folder, path);
      copies.add(session.folder);
    }
    assert.equal(copies.size, 2);
  } finally {
    stopSession(chat);
    stopSession(next.id);
  }
  const child = (await createFolder('Peony child', folder))!.id;
  assert.equal(await firstChatSetup(child, (await createChat({ folder: child })).id), null);
});

test('a new project never adopts an existing directory or overwrites a chat choice', async () => {
  const { folder, chat, create, review } = await first('Existing');
  const dir = join(home, 'Uuli/Projects/existing');
  mkdirSync(dir, { recursive: true });
  await assert.rejects(create());
  assert.equal(existsSync(join(dir, '.git')), false);
  assert.deepEqual(await folderDefaults(folder), {});
  await mem.setSetting(chatChoiceKey(chat), { profile: idOf(agent), mode: 'plan' });
  assert.equal(await review(), null);
  await assert.rejects(
    setupFirstChat(folder, { setupChat: chat, action: 'create', name: 'Unwanted' })
  );
  assert.equal(existsSync(join(home, 'Uuli/Projects/unwanted')), false);
});

test('setup closes for private, populated, delegated and multi-chat folders', async () => {
  const { folder, chat, review, create } = await first('Single');
  await mem.setSetting('access', { ...access, privateMode: true });
  assert.equal(await review(), null);
  await mem.setSetting('access', access);
  await mem.db.query('update chats set title_private=true where id=$1', [chat]);
  assert.equal(await review(), null);
  await mem.db.query('update chats set title_private=null where id=$1', [chat]);
  await mem.db.query(
    "insert into chat_messages(id,chat_id,role,text) values ('first-line',$1,'you','Hello')",
    [chat]
  );
  assert.equal(await review(), null);
  await assert.rejects(create());
  const multi = await first('Multi');
  const sibling = await createChat({ folder: multi.folder });
  assert.equal(await multi.review(), null);
  assert.equal(await firstChatSetup(multi.folder, sibling.id), null);
  const special = (await createFolder('Delegated'))!.id;
  assert.equal(
    await firstChatSetup(
      special,
      (await createChat({ folder: special, context: 'agent:helper' })).id
    ),
    null
  );
  assert.equal(await firstChatSetup(folder, sibling.id), null);
});

test('an existing isolated project can enable Auto but approval cannot follow a replacement', async () => {
  const original = await first('Starter');
  await original.create();
  const folder = (await createFolder('Linked'))!.id;
  const project = '~/Uuli/Projects/starter';
  await saveDefaults(folder, { project, isolated: true });
  const { id: chat } = await createChat({ folder });
  const offer = await firstChatSetup(folder, chat);
  assert.ok(offer && 'identity' in offer);
  const dir = join(home, 'Uuli/Projects/starter');
  renameSync(dir, dir + '-old');
  mkdirSync(join(dir, '.git'), { recursive: true });
  await assert.rejects(setupFirstChat(folder, { ...offer, setupChat: chat, action: 'enable' }));
  assert.ok(!(await folderDefaults(folder)).developer);
});

test('setup does not change an active host or follow a profile change', async () => {
  const { folder, chat, review, create } = await first('Local');
  const { selectionKey } = await import('#lib/server/hosts/selection.ts');
  await mem.setSetting(selectionKey(chat), 'remote');
  assert.equal(await review(), null);
  await mem.db.query('delete from settings where key=$1', [selectionKey(chat)]);
  await create();
  const offer = await review();
  assert.ok(offer && 'identity' in offer);
  try {
    await mem.setSetting('access', { ...access, agent: { cli: 'claude' } });
    await assert.rejects(setupFirstChat(folder, { ...offer, setupChat: chat, action: 'enable' }));
    assert.ok(!(await folderDefaults(folder)).developer);
  } finally {
    await mem.setSetting('access', access);
  }
});
