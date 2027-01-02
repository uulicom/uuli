import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { Run, Task } from '#lib/server/workflows/store-types.ts';
import type { Session } from '#lib/server/live/session.ts';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('chat-cascade');
const { memory } = await import('@uuli/memory');
const mem = await memory();
const { db } = mem;
const { createChat, deleteChat } = await import('#lib/server/chats.ts');
const { moveChats, archiveChats, unarchiveChats, createFolder, deleteFolder, deleteChats } =
  await import('#lib/server/chat-folders.ts');
const { workers } = await import('#lib/server/workflows/active.ts');
const { restoreWorkflowInputs } = await import('#lib/server/workflows/input.ts');
const { openPermitCall, askLocal, permitAsks } = await import('#lib/server/ai/permits.ts');
const { activateWorkerPermissions, activeWorkerGrant, reviewWorkerPermissions } =
  await import('#lib/server/live/worker-grants.ts');
const { connectorKey, treeKey, previousTreesKey, isolationKey, projectKey } =
  await import('#lib/server/folder-defaults.ts');
const { chatChoiceKey } = await import('#lib/server/chat-models.ts');
const { POST } = await import('../src/routes/api/chats/bulk/+server.ts');

async function fixture() {
  const folder = (await createFolder(randomUUID()))!.id;
  const parent = (await createChat({ folder })).id;
  const child = async (id = parent) => (await createChat({ context: 'handoff:' + id, folder })).id;
  const live = await child(),
    paused = await child(),
    done = await child(),
    older = await child();
  const nested = await child(done);
  await archiveChats([older]);
  // A documented task link follows a worker across folders. Context alone must not.
  const stranger = await child();
  await db.query('update chats set folder_id=null where id=any($1::text[])', [
    [done, stranger, nested]
  ]);
  const controller = new AbortController();
  for (const [id, status] of [
    [live, 'running'],
    [paused, 'needs_user'],
    [done, 'completed']
  ]) {
    const run = await db.query<Run>(
      `insert into workflow_runs(id,folder_id,parent_chat_id,status,title,stages)
      values($1,$2,$3,$4,'Survey','[{"id":"plan","name":"Plan","workers":[{}]}]') returning *`,
      [id, folder, parent, status]
    );
    const task = await db.query<Task>(
      `insert into workflow_tasks(id,run_id,child_chat_id,stage_id,title,brief,status,target,workspace)
        values($1,$1,$1,'plan','Survey','Inspect',$2,'{}','{}') returning *`,
      [id, status === 'needs_user' ? 'waiting_user' : status]
    );
    if (id === live) workers.set(id, { controller, task: task.rows[0], run: run.rows[0] });
  }
  const call = openPermitCall({ scope: 'chat:' + live, chat: live, where: 'A chat' }, [], true);
  const pending = askLocal(
    call,
    { preview: 'open-preview', title: 'Open the preview?', detail: 'Local page' },
    {},
    new AbortController().signal
  );
  await restoreWorkflowInputs(db);
  const cards = () => permitAsks().filter((card) => card.chat === live || card.chat === paused);
  assert.equal(cards().length, 2);
  const session: Session = {
    chat: live,
    id: randomUUID(),
    folder: '/checkout',
    shown: '/checkout',
    checks: [],
    commitsFine: null,
    started: '',
    ends: '',
    worktree: { branch: 'one', source: '/source', folder: '/checkout', common: '/source/.git' }
  };
  const grant = reviewWorkerPermissions(parent, [folder], {
    selected: [0],
    commands: true,
    worktrees: true,
    autoSave: true,
    commandPrefixes: ['npm test']
  })!;
  activateWorkerPermissions(session, grant, new AbortController().signal);
  assert.ok(activeWorkerGrant(session));
  async function stopped() {
    assert.ok(controller.signal.aborted);
    assert.equal(activeWorkerGrant(session), undefined);
    assert.equal(cards().length, 0);
    assert.equal(await pending, null);
    workers.delete(live);
    assert.equal(
      (await db.query('select id from chats where id=$1 and archived_at is null', [stranger])).rows
        .length,
      1
    );
  }
  return {
    parent,
    live,
    paused,
    done,
    older,
    nested,
    folder,
    stopped,
    ids: [parent, live, paused, done, older, nested]
  };
}

async function review(ids: string[], archive: boolean) {
  const request = new Request('http://localhost/api/chats/bulk', {
    method: 'POST',
    body: JSON.stringify({ action: 'review-trees', ids, operation: archive ? 'Archive' : 'Delete' })
  });
  return (await POST({ request } as Parameters<typeof POST>[0])).json();
}

test('archive stops active runs and restores only descendants with the matching stamp', async () => {
  const { parent, ids, live, paused, done, older, stopped, folder } = await fixture();
  assert.deepEqual(await review([parent, live], true), {
    workers: 4,
    count: 1,
    days: 7,
    trees: []
  });
  assert.deepEqual(await review([parent], false), { workers: 5, count: 1, days: 7, trees: [] });
  assert.equal(await archiveChats([parent]), 5);
  await stopped();
  const statuses = await db.query<{ id: string; run: string; task: string }>(
    'select r.id,r.status as run,t.status as task from workflow_runs r join workflow_tasks t on t.run_id=r.id where parent_chat_id=$1',
    [parent]
  );
  assert.equal(statuses.rows.length, 3);
  for (const row of statuses.rows) {
    assert.ok([live, paused, done].includes(row.id));
    assert.equal(row.run, row.id === done ? 'completed' : 'cancelled');
    assert.equal(row.task, row.run);
  }
  const archived = async () =>
    (
      await db.query<{ id: string }>(
        'select id from chats where id=any($1::text[]) and archived_at is not null',
        [ids]
      )
    ).rows.map((r) => r.id);
  assert.equal((await archived()).length, 6);
  await assert.rejects(createChat({ folder, context: 'handoff:' + parent }));
  assert.equal(await unarchiveChats([parent]), 5);
  assert.deepEqual(await archived(), [older]);
});

for (const method of ['single', 'bulk', 'folder']) {
  test(
    method + ' deletion cancels workers and clears their chat rows, workflow, settings and grants',
    async () => {
      const { parent, ids, folder, live, stopped } = await fixture();
      const keys = ids.flatMap((id) => [
        connectorKey(id),
        treeKey(id),
        previousTreesKey(id),
        isolationKey(id),
        projectKey(id),
        chatChoiceKey(id),
        'github-watch:' + id,
        'linked-pulls:' + id
      ]);
      for (const key of keys) await mem.setSetting(key, true);
      const maps = ['file-saving:' + randomUUID(), 'web-pages:' + randomUUID()];
      for (const key of maps)
        await mem.setSetting(key, {
          ...Object.fromEntries(ids.map((id) => ['chat:' + id, true])),
          other: true
        });
      if (method === 'single') {
        await deleteChat(parent, { onlyEmpty: true });
        assert.ok(workers.get(live)?.controller && !workers.get(live)?.controller?.signal.aborted);
        await deleteChat(parent);
      } else if (method === 'bulk')
        assert.equal((await deleteChats([parent, live, parent])).chats, ids.length);
      else assert.equal((await deleteFolder(folder, { chats: 'delete' })).deleted, ids.length);
      await stopped();
      assert.equal(
        (await db.query('select id from chats where id=any($1::text[])', [ids])).rows.length,
        0
      );
      assert.equal(
        (await db.query('select id from workflow_runs where parent_chat_id=$1', [parent])).rows
          .length,
        0
      );
      assert.equal(
        (await db.query('select id from workflow_tasks where id=any($1::text[])', [ids])).rows
          .length,
        0
      );
      assert.equal(
        (await db.query('select key from settings where key=any($1::text[])', [keys])).rows.length,
        0
      );
      for (const key of maps) assert.deepEqual(await mem.getSetting(key), { other: true });
    }
  );
}

test('moving an archived parent restores its own workers without moving a foreign context match', async () => {
  const folder = (await createFolder(randomUUID()))!.id;
  const parent = (await createChat({ folder })).id;
  const child = async () => (await createChat({ context: 'handoff:' + parent, folder })).id;
  const linked = await child(),
    old = await child(),
    unrelated = await child();
  await db.query('update chats set folder_id=null where id=$1', [unrelated]);
  await archiveChats([old]);
  await archiveChats([parent]);
  const destination = (await createFolder(randomUUID()))!.id;
  assert.equal(await moveChats([parent], destination), 3);
  const { rows } = await db.query<{ id: string; folder_id: string | null; archived: boolean }>(
    'select id,folder_id,archived_at is not null as archived from chats where id=any($1::text[])',
    [[parent, linked, old, unrelated]]
  );
  assert.equal(rows.length, 4);
  for (const row of rows) {
    assert.equal(row.archived, row.id === old);
    assert.equal(row.folder_id, row.id === unrelated ? null : destination);
  }
});

test('archive shortcut is off by default, reversible and scoped to Archive', async () => {
  const id = (await createChat({})).id;
  async function save(enabled: unknown, folder?: string, extra: object = {}) {
    const request = new Request('http://localhost/api/chats/bulk', {
      method: 'POST',
      body: JSON.stringify({
        action: 'archive-shortcut',
        ...extra,
        ids: [],
        enabled,
        scope: folder ? 'folder' : 'global',
        folder
      })
    });
    return POST({ request } as Parameters<typeof POST>[0]);
  }
  await assert.rejects(save('true'), { status: 400 });
  assert.equal((await review([id], true)).shortcut, undefined);
  const folder = (await createFolder(randomUUID()))!.id;
  const other = (await createFolder(randomUUID()))!.id;
  const a = (await createChat({ folder })).id;
  const b = (await createChat({ folder: other })).id;
  assert.equal((await review([a], true)).archiveFolder, folder);
  await save(true, folder);
  assert.equal((await review([a], true)).shortcut, true);
  assert.equal((await review([b], true)).shortcut, undefined);
  assert.equal((await review([a, b], true)).shortcut, undefined);
  assert.equal((await review([a, id], true)).shortcut, undefined);
  await save(true, other);
  assert.equal((await review([a, b], true)).shortcut, true);
  await assert.rejects(save(true, folder, { mode: 'permanent' }), { status: 400 });
  const approved = { mode: 'permanent', confirmedPermanent: true };
  await save(true, folder, approved);
  assert.equal((await review([a], true)).permanent, true);
  assert.equal((await review([a, b], true)).shortcut, undefined);
  assert.equal((await review([a], false)).shortcut, undefined);
  await save(true, undefined, approved);
  assert.equal((await review([a, b, id], true)).permanent, true);
  await save(false);
  await save(true, folder);
  assert.equal((await review([a], true)).permanent, undefined);
  await save(false, other);
  await save(true);
  assert.equal((await review([a, b, id], true)).shortcut, true);
  assert.equal((await review([id], true)).shortcut, true);
  assert.equal((await review([id], false)).shortcut, undefined);
  await save(false);
  assert.equal((await review([a], true)).shortcut, true);
  assert.equal((await review([b], true)).shortcut, undefined);
  assert.equal((await review([id], true)).shortcut, undefined);
});
