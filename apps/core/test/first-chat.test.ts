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

test('choosing Auto before the first send keeps setup available without authorizing a new project', async () => {
  const { saveChatChoice } = await import('#lib/server/chat-model-change.ts');
  const { modeScope, startAuto } = await import('#lib/server/live/mode.ts');
  const { folder, chat, review, create } = await first('Orchard draft');
  const choice = { profile: idOf(agent), mode: 'auto' };
  assert.deepEqual(await review(), { canEnable: true });
  await saveChatChoice({ chat, choice, reviewed: await modeScope(chat) });
  assert.deepEqual(await review(), { canEnable: true });
  await create();
  const project = '~/Uuli/Projects/orchard-draft';
  assert.deepEqual(await folderDefaults(folder), { project, isolated: true });
  assert.deepEqual(await mem.getSetting(chatChoiceKey(chat)), choice);
  const path = join(home, 'Uuli/Projects/orchard-draft');
  assert.equal(
    await startAuto(chat, path, agent, project, new AbortController().signal, true),
    undefined
  );
  const offer = await review();
  assert.ok(offer && 'project' in offer && offer.project === project);
  await setupFirstChat(folder, { ...offer, setupChat: chat, action: 'enable' });
  assert.deepEqual(await mem.getSetting(chatChoiceKey(chat)), { ...choice, autoProject: project });
  assert.equal((await folderDefaults(folder)).developer?.scope, 'folder');
});

test('a different profile or an existing project approval still closes quick setup', async () => {
  const { chat, review, create } = await first('Unrelated choices');
  for (const choice of [
    { profile: 'other', mode: 'auto' },
    { profile: idOf(agent), mode: 'auto', autoProject: '~/Uuli/Projects/elsewhere' }
  ]) {
    await mem.setSetting(chatChoiceKey(chat), choice);
    assert.equal(await review(), null);
    await assert.rejects(create());
    assert.deepEqual(await mem.getSetting(chatChoiceKey(chat)), choice);
  }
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

test('phone folder creation, draft preview and first-chat project setup use desktop defaults', async (t) => {
  await mem.setSetting('access', access);
  const { desktopBridge } = await import('#lib/server/remote/bridge.ts');
  const peer = {
    deviceId: crypto.randomUUID(),
    label: 'Pocket',
    identityPubKey: 'fixture',
    dhPubKey: 'fixture'
  };
  const bridge = desktopBridge(
    () => true,
    async () => {}
  );
  t.after(() => bridge.close());
  const ask = (action: import('@uuli/remote-protocol').Action) =>
    bridge.action(action, [], () => {}, peer);
  assert.equal((await ask({ type: 'chats.list' })).canCreateFolder, true);
  await assert.rejects(ask({ type: 'folders.create', name: '  ' }));
  const parent = (await ask({ type: 'folders.create', name: 'Garden' })).createdFolder!.id;
  const folder = (await ask({ type: 'folders.create', parent, name: ' Blue iris ' }))
    .createdFolder!;
  assert.equal(folder.name, 'Blue iris');
  assert.equal(folder.parent, parent);
  const folderId = folder.id;
  assert.ok(
    (await ask({ type: 'chats.list' })).folders?.some(
      (f) => f.id === folderId && f.parent === parent
    )
  );
  const peek = await ask({ type: 'folders.setup', folderId });
  assert.equal(peek.folderSetup?.canEnable, true);
  assert.equal(
    (await mem.db.query('select id from chats where folder_id=$1', [folderId])).rows.length,
    0
  );
  const chatId = (await ask({ type: 'chats.create', setup: { folder: folderId } })).chatId!;
  assert.equal((await ask({ type: 'chats.read', chatId })).setupFolderId, folderId);
  const review = async () => (await ask({ type: 'folders.setup', folderId, chatId })).folderSetup;
  const revision = (await review())!.revision;
  assert.equal((await ask({ type: 'folders.setup', folderId })).folderSetup, undefined);
  const change = {
    type: 'folders.configure',
    folderId,
    chatId,
    revision,
    change: { action: 'create', name: folder.name }
  } as const;
  assert.ok((await ask({ ...change, revision: peek.folderSetup!.revision })).issue);
  assert.ok((await ask({ ...change, folderId: parent })).issue);
  const other = await bridge.action(change, [], () => {}, {
    ...peer,
    deviceId: crypto.randomUUID()
  });
  assert.ok(other.issue);
  assert.equal((await ask(change)).saved, 'changed');
  const project = '~/Uuli/Projects/blue-iris';
  assert.deepEqual(await folderDefaults(folderId), { project, isolated: true });
  assert.equal(await mem.getSetting(projectKey(chatId)), project);
  assert.ok((await ask(change)).issue);
  const offer = await review();
  assert.equal(offer?.project, project);
  assert.equal(offer?.folderPath, 'Garden / Blue iris');
  assert.ok(offer && !('identity' in offer) && !('profile' in offer));
  const enable = {
    ...change,
    revision: offer.revision,
    change: { action: 'enable', confirmed: true }
  } as const;
  assert.ok((await ask({ ...enable, revision })).issue);
  assert.ok(
    (await bridge.action(enable, [], () => {}, { ...peer, deviceId: crypto.randomUUID() })).issue
  );
  await mem.setSetting('access', { ...access, agent: { cli: 'claude' } });
  assert.ok((await ask(enable)).issue);
  await mem.setSetting('access', access);
  assert.ok(!(await folderDefaults(folderId)).developer);
  assert.equal((await ask(enable)).saved, 'changed');
  assert.equal((await folderDefaults(folderId)).developer?.scope, 'folder');
  assert.equal((await mem.getSetting<{ mode: string }>(chatChoiceKey(chatId)))?.mode, 'auto');
  assert.ok((await ask(enable)).issue);
  const next = await createChat({ folder: folderId });
  assert.equal((await mem.getSetting<{ mode: string }>(chatChoiceKey(next.id)))?.mode, 'auto');
  assert.equal(await review(), undefined);
});

test('first project setup stores a team login only for that folder, without granting Auto', async () => {
  const { folder, chat } = await first('Garden tools');
  const request = { setupChat: chat, action: 'create', name: 'Garden tools' };
  await assert.rejects(
    setupFirstChat(folder, { ...request, teamLogins: { claude: idOf(agent) } }),
    { status: 400 }
  );
  assert.equal(existsSync(join(home, 'Uuli/Projects/garden-tools')), false);
  const teamLogins = { codex: idOf(agent) };
  await setupFirstChat(folder, { ...request, teamLogins });
  const saved = await folderDefaults(folder);
  assert.deepEqual(saved.teamLogins, teamLogins);
  assert.equal(saved.developer, undefined);
  assert.equal(saved.choice, undefined);
  assert.equal((await folderDefaults((await first('Garden shed')).folder)).teamLogins, undefined);
});
