import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Run, Task } from '#lib/server/workflows/store-types.ts';

const { memory } = await import('@uuli/memory');
const { createChat, deleteChat } = await import('#lib/server/chats.ts');
const { archiveChats, createFolder, unarchiveChats } = await import('#lib/server/chat-folders.ts');
const { workers } = await import('#lib/server/workflows/active.ts');
const { enqueueNotice, cancelWake, wakesIdle } = await import('#lib/server/workflows/wakeups.ts');
const { activateWorkerPermissions, envelopePermissions, workerPermissionsCurrent } =
  await import('#lib/server/live/worker-grants.ts');
for (const action of ['archive', 'delete']) {
  test(
    '9. Parent ' +
      action +
      ' stops live workers, drops queued wakeups and preserves unrelated chats',
    async (t) => {
      const { db } = await memory();
      const folder = (await createFolder(randomUUID()))!.id;
      const parent = (await createChat({ folder })).id;
      const child = (await createChat({ folder, context: 'handoff:' + parent })).id;
      const other = (await createChat({ folder })).id;
      const id = randomUUID();
      const scope = {
        version: 1,
        posture: 'plan' as const,
        allowLocalPreviews: false,
        approvedProviders: [{ cli: 'codex', profileId: 'primary' }],
        maxConcurrency: 2
      };
      const permissions = envelopePermissions(parent, [folder], scope);
      const steps = [
        { id: 'research', name: 'Research', envelope: scope, permissions, workers: [{}] }
      ];
      const run = (
        await db.query<Run>(
          "insert into workflow_runs(id,folder_id,parent_chat_id,status,title,stages) values($1,$2,$3,'running','Inventory',$4) returning *",
          [id, folder, parent, JSON.stringify(steps)]
        )
      ).rows[0];
      const task = (
        await db.query<Task>(
          "insert into workflow_tasks(id,run_id,child_chat_id,stage_id,title,brief,status,target,workspace) values($1,$2,$3,'research','Inventory','Read','running','{}','{}') returning *",
          [randomUUID(), id, child]
        )
      ).rows[0];
      const controller = new AbortController();
      workers.set(child, { controller, run, task });
      const idle = wakesIdle();
      enqueueNotice(parent, id, task.id, 'Research completed', 60_000);
      t.after(() => {
        workers.delete(child);
        cancelWake(id);
      });
      assert.ok(!wakesIdle());
      if (action === 'archive') {
        assert.equal(await archiveChats([parent]), 2);
        assert.equal(
          (await db.query<Task>('select status from workflow_tasks where id=$1', [task.id])).rows[0]
            .status,
          'cancelled'
        );
        assert.equal(
          (
            await db.query(
              'select id from chats where id=any($1::text[]) and archived_at is not null',
              [[parent, child]]
            )
          ).rows.length,
          2
        );
        assert.equal(await unarchiveChats([parent]), 2);
        assert.equal(
          (await db.query<Run>('select status from workflow_runs where id=$1', [id])).rows[0]
            .status,
          'cancelled'
        );
      } else {
        await deleteChat(parent);
        assert.equal(
          (await db.query('select id from chats where id=any($1::text[])', [[parent, child]])).rows
            .length,
          0
        );
        assert.equal(
          (await db.query('select id from workflow_runs where id=$1', [id])).rows.length,
          0
        );
      }
      assert.ok(controller.signal.aborted);
      assert.ok(!workerPermissionsCurrent(permissions, child));
      if (idle) assert.ok(wakesIdle());
      assert.equal(
        (await db.query('select id from chats where id=$1 and archived_at is null', [other])).rows
          .length,
        1
      );
    }
  );
}
