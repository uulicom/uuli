// Looking after many chats (2026-12-05): archive and bring back, folders, and deletes that say
// exactly how many chats went. On a temp memory, with invented chats.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';

const root = mkdtempSync(join(tmpdir(), 'uuli-chat-folders-'));
const keepHome = process.env.HOME;
process.env.HOME = join(root, 'home');
process.env.UULI_HOME = join(root, 'uuli');
process.env.UULI_NO_WATCH = '1';
mkdirSync(process.env.HOME, { recursive: true });
mkdirSync(process.env.UULI_HOME, { recursive: true });
after(() => {
  process.env.HOME = keepHome;
  rmSync(root, { recursive: true, force: true });
});

const { memory } = await import('@uuli/memory');
const { createChat, getChat, listChats, markChatRetained, touchEmptyChat, pruneEmptyChats } =
  await import('../src/lib/server/chats.ts');
const {
  archiveChats,
  createFolder,
  deleteChats,
  deleteFolder,
  listFolders,
  moveChats,
  moveFolder,
  renameFolder,
  unarchiveChats
} = await import('../src/lib/server/chat-folders.ts');

const db = (await memory()).db;

test('starting in a folder saves the destination before the first line and rejects a removed folder', async () => {
  const { POST } = await import('../src/routes/api/chats/+server.ts');
  const folder = await createFolder('Garden');
  assert.ok(folder);
  const make = () =>
    POST({
      request: new Request('http://localhost/api/chats', {
        method: 'POST',
        body: JSON.stringify({ folder: folder.id })
      })
    } as Parameters<typeof POST>[0]);
  const { chat } = await (await make()).json();
  assert.equal(chat.folder_id, folder.id);
  await db.query(
    "insert into chat_messages (id,chat_id,role,text) values ($1,$2,'you','First message')",
    [crypto.randomUUID(), chat.id]
  );
  assert.equal((await listChats()).find((c) => c.id === chat.id)?.folder_id, folder.id);
  await deleteFolder(folder.id, { chats: 'keep' });
  await assert.rejects(make(), { status: 404 });
  assert.equal((await listChats()).length, 1);
});

/** An invented chat with two lines in it. */
async function chat(title: string): Promise<string> {
  const c = await createChat({ title });
  for (const [role, text] of [
    ['you', `About ${title}`],
    ['uuli', 'Here is a thought.']
  ])
    await db.query(`insert into chat_messages (id, chat_id, role, text) values ($1, $2, $3, $4)`, [
      crypto.randomUUID(),
      c.id,
      role,
      text
    ]);
  return c.id;
}

const messages = async () =>
  (await db.query<{ n: number }>(`select count(*)::int as n from chat_messages`)).rows[0].n;
const row = async (id: string) => (await listChats()).find((c) => c.id === id);

test('the drawer identifies a waiting reply and clears it when read', async () => {
  const id = await chat('Garden');
  const reply = crypto.randomUUID();
  await db.query(
    "insert into chat_messages (id,chat_id,role,text,inbox_unread,created_at) values ($1,$2,'uuli','Ready',true,now()+interval '1 second')",
    [reply, id]
  );
  assert.equal((await row(id))?.unreadReply, reply);
  await db.query('update chat_messages set inbox_unread=false where id=$1', [reply]);
  assert.equal((await row(id))?.unreadReply, null);
});

beforeEach(async () => {
  await db.query(`delete from chats`);
  await db.query(`delete from chat_folders`);
});

test('archiving tucks chats away and bringing them back restores them', async () => {
  const a = await chat('Sourdough starter');
  const b = await chat('Bike route to the lake');
  const c = await chat('Gift ideas');

  assert.equal(await archiveChats([a, b]), 2);
  // Archiving again changes nothing, and says so.
  assert.equal(await archiveChats([a]), 0);
  assert.ok((await row(a))?.archived_at);
  assert.ok((await row(b))?.archived_at);
  assert.equal((await row(c))?.archived_at, null);
  // An archived chat is still listed (so search finds it) and still opens with its lines.
  assert.equal((await listChats()).length, 3);
  assert.equal((await getChat(a))?.messages.length, 2);

  assert.equal(await unarchiveChats([a, b, c]), 2);
  assert.equal((await row(a))?.archived_at, null);
});

test('ids that are not chats, repeats and junk change nothing', async () => {
  const a = await chat('Sourdough starter');
  assert.equal(await archiveChats([a, a, 'no-such-chat', 7, null]), 1);
  assert.equal(await archiveChats('not a list'), 0);
  assert.deepEqual(await deleteChats([], []), { chats: 0, folders: 0 });
  assert.equal((await listChats()).length, 1);
});

test('nested paths follow moves without cycles or changes to child chats', async () => {
  const { folderTree } = await import('../src/lib/chats/folder-tree.ts');
  const a = (await createFolder('Home'))!.id;
  const b = (await createFolder('School'))!.id;
  const c = (await createFolder('Events', a))!.id;
  const d = (await createFolder('June', c))!.id;
  await createFolder('Events', b);
  const paths = async () => folderTree(await listFolders()).map((x) => x.path);
  assert.deepEqual(await paths(), [
    'Home',
    'Home / Events',
    'Home / Events / June',
    'School',
    'School / Events'
  ]);
  assert.equal(await createFolder('Missing', 'missing'), null);
  const ids = [await chat('Schedule'), await chat('Menu')];
  assert.equal(await moveChats(ids, d), 2);
  await archiveChats(ids);
  assert.equal(await moveFolder(a, d), false);
  assert.equal(await moveFolder(a, a), false);
  assert.equal(await moveFolder(a, 'missing'), false);
  assert.equal(await moveFolder('missing', b), false);
  assert.equal(await moveFolder(c, null), true);
  assert.equal(await moveFolder(a, d), true);
  await unarchiveChats(ids);
  assert.equal((await row(ids[0]))?.folder_id, d);
  assert.ok((await paths()).includes('Events / June / Home'));
  await deleteFolder(c, { chats: 'delete' });
  assert.equal((await row(ids[1]))?.folder_id, d);
  assert.ok((await paths()).includes('June / Home'));
  await deleteChats([], [d, b]);
  assert.deepEqual(await paths(), ['Home', 'Events']);
  assert.equal((await row(ids[0]))?.folder_id, null);
});

test('folders are made in order, renamed, and count the chats they show', async () => {
  const recipes = await createFolder('  Recipes  ');
  const trips = await createFolder('Trips');
  assert.ok(recipes && trips);
  assert.equal(recipes.name, 'Recipes');
  assert.equal(await createFolder('   '), null);
  assert.equal(await createFolder(undefined), null);

  const a = await chat('Sourdough starter');
  const b = await chat('Lentil soup');
  const c = await chat('Bike route to the lake');
  assert.equal(await moveChats([a, b], recipes.id), 2);
  assert.equal(await moveChats([c], trips.id), 1);
  assert.equal(await moveChats([c], 'no-such-folder'), null);
  assert.equal((await row(a))?.folder_id, recipes.id);

  assert.deepEqual(
    (await listFolders()).map((f) => [f.name, f.count]),
    [
      ['Recipes', 2],
      ['Trips', 1]
    ]
  );

  assert.equal(await renameFolder(recipes.id, 'Cooking'), true);
  assert.equal(await renameFolder(recipes.id, ''), false);
  assert.equal(await renameFolder('no-such-folder', 'Nope'), false);
  assert.equal((await listFolders())[0].name, 'Cooking');

  // An archived chat keeps its folder for when it comes back, and is not counted meanwhile.
  await archiveChats([a]);
  assert.equal((await listFolders())[0].count, 1);
  await unarchiveChats([a]);
  assert.equal((await row(a))?.folder_id, recipes.id);
  assert.equal((await listFolders())[0].count, 2);

  // Out of any folder.
  assert.equal(await moveChats([a], null), 1);
  assert.equal((await row(a))?.folder_id, null);
});

test('moving an archived chat into a folder brings it back', async () => {
  const f = await createFolder('Trips');
  const a = await chat('Bike route to the lake');
  await archiveChats([a]);
  assert.equal(await moveChats([a], f!.id), 1);
  const now = await row(a);
  assert.equal(now?.archived_at, null);
  assert.equal(now?.folder_id, f!.id);
});

test('deleting many chats deletes exactly those, with their messages, and says how many', async () => {
  const ids = [];
  for (const t of ['One', 'Two', 'Three', 'Four', 'Five']) ids.push(await chat(t));
  assert.equal(await messages(), 10);

  const r = await deleteChats([ids[0], ids[1], ids[2], 'no-such-chat']);
  assert.deepEqual(r, { chats: 3, folders: 0 });
  assert.deepEqual((await listChats()).map((c) => c.title).sort(), ['Five', 'Four']);
  assert.equal(await messages(), 4);
  assert.equal(await getChat(ids[0]), null);
});

test('deleting a folder sends its chats back to the list unless told to delete them', async () => {
  const keep = await createFolder('Recipes');
  const a = await chat('Sourdough starter');
  const b = await chat('Lentil soup');
  await moveChats([a, b], keep!.id);

  assert.deepEqual(await deleteFolder(keep!.id), { ok: true, deleted: 0, released: 2 });
  assert.equal((await listFolders()).length, 0);
  assert.equal((await listChats()).length, 2);
  assert.equal((await row(a))?.folder_id, null);
  assert.equal(await messages(), 4);

  const gone = await createFolder('Trips');
  const c = await chat('Bike route to the lake');
  const old = await chat('Last year at the coast');
  await moveChats([a, c, old], gone!.id);
  await archiveChats([old]);

  // Only the chats the folder shows are deleted: the archived one stays in the archive.
  assert.deepEqual(await deleteFolder(gone!.id, { chats: 'delete' }), {
    ok: true,
    deleted: 2,
    released: 0
  });
  assert.deepEqual((await listChats()).map((x) => x.title).sort(), [
    'Last year at the coast',
    'Lentil soup'
  ]);
  const kept = await row(old);
  assert.ok(kept?.archived_at);
  assert.equal(kept?.folder_id, null);
  assert.equal(await messages(), 4);

  assert.deepEqual(await deleteFolder('no-such-folder'), { ok: false, deleted: 0, released: 0 });
});

test('folders deleted with chats: the chats named go, the rest go back to the list', async () => {
  const f = await createFolder('Recipes');
  const g = await createFolder('Trips');
  const a = await chat('Sourdough starter');
  const b = await chat('Lentil soup');
  const c = await chat('Bike route to the lake');
  const d = await chat('Gift ideas');
  await moveChats([a, b], f!.id);
  await moveChats([c], g!.id);

  const r = await deleteChats([a, d], [f!.id]);
  assert.deepEqual(r, { chats: 2, folders: 1 });
  assert.deepEqual(
    (await listFolders()).map((x) => x.name),
    ['Trips']
  );
  assert.equal((await row(b))?.folder_id, null);
  assert.equal((await row(c))?.folder_id, g!.id);
  assert.equal(await messages(), 4);
});

test('a reset of what Uuli gathered keeps chats and their folders', async () => {
  const f = await createFolder('Recipes');
  const a = await chat('Sourdough starter');
  await moveChats([a], f!.id);
  await (await memory()).resetGathered();
  assert.equal((await listFolders()).length, 1);
  assert.equal((await row(a))?.folder_id, f!.id);
});

test('opening a new chat never sweeps a draft or another recent chat', async () => {
  const { POST } = await import('../src/routes/api/chats/+server.ts');
  const kept = await chat('Kept');
  const left = (await createChat({})).id;
  await db.query(`update chats set updated_at = now() - interval '1 hour' where id = $1`, [left]);
  const fresh = (await createChat({})).id;
  const r = await POST({
    request: new Request('http://x/api/chats', { method: 'POST', body: '{}' })
  } as never);
  const made = ((await r.json()) as { chat: { id: string } }).chat.id;
  const ids = (await listChats()).map((c) => c.id).sort();
  assert.deepEqual(ids, [kept, left, fresh, made].sort());
  assert.equal((await row(made))?.count, 0);
});

test('renaming a blank chat keeps it in its folder through cleanup, even with the placeholder name', async () => {
  const { renameChat } = await import('../src/lib/server/chat-privacy.ts');
  const { deleteChat } = await import('../src/lib/server/chats.ts');
  const { POST, GET } = await import('../src/routes/api/chats/+server.ts');
  const folder = (await createFolder('Cooking'))!.id;
  for (const title of ['Baking', 'New chat']) {
    const { id } = await createChat({ folder });
    await db.query("update chats set updated_at=now()-interval '25 hours' where id=$1", [id]);
    assert.equal(await renameChat(id, title), true);
    await deleteChat(id, { onlyEmpty: true });
    await POST({
      request: new Request('http://x/api/chats', { method: 'POST', body: '{}' })
    } as never);
    const found = (await (await GET()).json()).chats.find((c: { id: string }) => c.id === id);
    assert.equal(found.title_renamed, true);
    assert.equal(found.retained, true);
    assert.equal(found.title, title);
    assert.equal(found.folder_id, folder);
    assert.equal(found.count, 0);
    await deleteChat(id);
    assert.equal(await row(id), undefined);
  }
});

test('only an untouched chat left for 24 hours expires, even without another new chat', async () => {
  const { hasStoredActivity } = await import('#lib/chats/activity.ts');
  const folder = (await createFolder('Workshop'))!.id;
  const empty = async () => (await createChat({ folder, context: 'agent:builtin-pm' })).id;
  const [
    abandoned,
    recent,
    open,
    typed,
    draft,
    project,
    tree,
    previous,
    approved,
    root,
    archived,
    moved
  ] = await Promise.all(Array.from({ length: 12 }, empty));
  const child = (await createChat({ folder, context: 'handoff:' + root })).id;
  const named = (await createChat({ title: 'Baking' })).id;
  const sent = await empty();
  await db.query(
    "insert into chat_messages (id,chat_id,role,text) values ('one',$1,'you','Hello')",
    [sent]
  );
  await db.query("insert into unfinished(slot,chat_id,body) values ($1,$2,'A draft')", [
    'chat:' + draft,
    draft
  ]);
  await db.query(
    "insert into approval_history(id,chat_id,category,decision,scope) values ('first',$1,'example','allowed','chat')",
    [approved]
  );
  const mem = await memory();
  await mem.setSetting('chat-project:' + project, 'example');
  await mem.setSetting('chat-worktree:' + tree, 'example');
  await mem.setSetting('chat-previous-worktrees:' + previous, []);
  await archiveChats([archived]);
  await moveChats([moved], null);
  await db.query("update chats set updated_at=now()-interval '25 hours'");
  await db.query("update chats set updated_at=now()-interval '23 hours' where id=$1", [recent]);
  await touchEmptyChat(open);
  await markChatRetained(typed);
  const visible = [
    typed,
    draft,
    project,
    tree,
    previous,
    approved,
    root,
    child,
    named,
    sent,
    moved
  ];
  const rows = await listChats();
  for (const id of visible)
    assert.equal(hasStoredActivity(rows.find((c) => c.id === id)!), true, id);
  for (const id of [abandoned, recent, open])
    assert.equal(hasStoredActivity(rows.find((c) => c.id === id)!), false, id);
  await pruneEmptyChats();
  assert.deepEqual(
    (await listChats()).map((c) => c.id).sort(),
    [...visible, archived, recent, open].sort()
  );
  await db.query("update chats set last_viewed_at=now()-interval '24 hours' where id=$1", [open]);
  await pruneEmptyChats();
  assert.equal(await row(open), undefined);
});

test('a batch of new placeholders cannot displace saved conversations at the list cap', async () => {
  const kept = await chat('Keep this');
  await db.query(
    "insert into chats(id,title) select 'blank-'||n, 'New chat' from generate_series(1,501) n"
  );
  const rows = await listChats();
  assert.ok(rows.some((c) => c.id === kept && c.retained));
  assert.equal(rows.filter((c) => !c.retained).length, 500);
});

test('worker moves require their actual parent, but workers archive and delete independently', async () => {
  const parent = await chat('Garden');
  const other = await chat('Other');
  const folder = (await createFolder('Projects', null, { connectors: false }))!.id;
  const workers = await Promise.all(
    ['Water', 'Light'].map((title) => createChat({ title, context: 'handoff:' + parent }))
  );
  const ids = workers.map((w) => w.id);
  await assert.rejects(moveChats([other, ...ids], folder), { status: 409 });
  for (const id of [parent, other, ...ids]) assert.equal((await row(id))?.folder_id, null);
  assert.equal(await archiveChats(ids), 2);
  assert.equal((await row(parent))?.archived_at, null);
  assert.equal(await moveChats([parent], folder, { connectors: false }), 3);
  const { connectorKey } = await import('#lib/server/folder-defaults.ts');
  const mem = await memory();
  assert.equal(await mem.getSetting(connectorKey(parent)), false);
  for (const id of ids) {
    assert.equal(await mem.getSetting(connectorKey(id)), null);
    const worker = await row(id);
    assert.equal(worker?.folder_id, folder);
    assert.ok(worker?.archived_at);
  }
  assert.equal(await unarchiveChats(ids), 2);
  assert.equal(await moveChats([parent, ...ids], null), 3);
  for (const id of ids) assert.equal((await row(id))?.folder_id, null);
  assert.deepEqual(await deleteChats(ids), { chats: 2, folders: 0 });
  assert.ok(await row(parent));
});

test('moving a parent waits for active runs and keeps finished runs and workers together', async () => {
  const { track } = await import('./workflow-fixture.ts');
  const folder = (await createFolder('Projects'))!.id;
  const parent = await chat('Garden');
  const context = 'handoff:' + parent;
  const child = (await createChat({ context })).id;
  const dispatch = {
    parent,
    child,
    title: 'Check',
    brief: 'Check the plants',
    target: { cli: 'codex', profileId: 'example', mode: 'plan' },
    batch: crypto.randomUUID(),
    isolated: false
  } as const;
  const { runId } = await track(db, dispatch);
  const setStatus = (status: string) =>
    db.query('update workflow_runs set status=$2 where id=$1', [runId, status]);
  const check = async (expected: string | null) => {
    const run = await db.query<{ folder_id: string | null }>(
      'select folder_id from workflow_runs where id=$1',
      [runId]
    );
    assert.equal(run.rows[0].folder_id, expected);
    assert.equal((await row(parent))?.folder_id, expected);
    assert.equal((await row(child))?.folder_id, expected);
  };
  for (const status of ['running', 'waiting_gate', 'paused_quota', 'interrupted']) {
    await setStatus(status);
    await assert.rejects(moveChats([parent], folder), { status: 409 });
    await check(null);
  }
  await setStatus('completed');
  await moveChats([parent], folder);
  await check(folder);
  // A launch approved before the move cannot attach in the old location.
  await assert.rejects(createChat({ context }), { status: 409 });
  await assert.rejects(track(db, dispatch), /Destination changed/);
  await moveChats([parent], null);
  await check(null);
});

test('restoring to a missing destination keeps the archived chat in its original folder', async () => {
  const original = await createFolder('Original');
  const destination = await createFolder('Destination');
  const id = await chat('Choose a folder');
  await moveChats([id], original!.id);
  await archiveChats([id]);
  await deleteFolder(destination!.id);
  assert.equal(await moveChats([id], destination!.id), null);
  assert.ok((await row(id))?.archived_at);
  assert.equal((await row(id))?.folder_id, original!.id);
  await moveChats([id], null);
  assert.equal((await row(id))?.archived_at, null);
  assert.equal((await row(id))?.folder_id, null);
});
