import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { useThrowawayHome } from './home.ts';
const root = useThrowawayHome('worker-stop', { scan: true });
const { team, parentTurn, mem, db, access } = await import('./worker-fixture.ts');
const { orchestration } = await import('#lib/server/workflows/tools.ts');
const { startSession, sessionOf } = await import('#lib/server/live/session.ts');
const { reservePreviewPort, portReserved } = await import('#lib/server/live/preview-ports.ts');
const { newSet, wait, getSet } = await import('#lib/server/live/changes.ts');
const { waitForWork, workRequest } = await import('#lib/server/live/work-wait.ts');
const { workers } = await import('#lib/server/workflows/active.ts');
await mem.setSetting('access', access);
await mem.setSetting('maxConcurrentWorkers', 0);
for (const whole of [false, true]) {
  test(
    'control_workers stops ' + (whole ? 'a run' : 'one worker') + ' and clears its reviews',
    async (t) => {
      const a = await team(t, ['running', 'running']);
      const task = a.rows[0],
        child = task.child_chat_id!;
      const turn = await parentTurn(t, a.parent);
      const folder = join(realpathSync(root), 'home', task.id);
      mkdirSync(join(folder, '.git'), { recursive: true });
      const opened = startSession(child, folder, access);
      assert.ok(opened.ok);
      const { session } = opened;
      const jobs = (globalThis as typeof globalThis & { uuliLaunchJobs: Map<string, unknown> })
        .uuliLaunchJobs;
      const cancel = new AbortController();
      jobs.set(session.id, { cancel, origin: { run: a.id } });
      t.after(() => {
        jobs.delete(session.id);
      });
      const controller = new AbortController();
      workers.set(child, { run: a.run, task, controller, turnSession: session.id });
      const port = await reservePreviewPort(session.id, new AbortController().signal, () => false);
      assert.ok(port && portReserved(port));
      const set = newSet(child, 'session', folder, session.id);
      wait(set, {
        kind: 'create',
        path: join(folder, 'file'),
        shown: 'file',
        root: folder,
        base: null,
        baseText: null,
        text: 'sample'
      });
      await db.query(
        "insert into chat_messages(id,chat_id,role,text) values($1,$2,'you','sample')",
        [child, child]
      );
      await db.query(
        "insert into chat_questions(id,source,provider,questions) values($1,$1,'claude','[]')",
        [child]
      );
      await db.query(
        "insert into workflow_proposals(id,source,status,proposal) values($1,$1,'waiting',$2)",
        [child, JSON.stringify({ runId: a.id, change: { ids: [task.id] } })]
      );
      const decisions = new AbortController();
      t.after(() => decisions.abort());
      const pending = waitForWork(child, 'start', folder, decisions.signal, () => {});
      const other = a.rows[1].child_chat_id!;
      const sibling = waitForWork(other, 'start', folder, decisions.signal, () => {});
      const result = await orchestration(turn, 'control_workers', {
        action: 'stop',
        runId: a.id,
        ...(!whole && { workerIds: [task.id] })
      });
      assert.ok(!result.refused, JSON.stringify(result));
      assert.deepEqual(
        (await a.tasks()).map((t) => t.status),
        ['cancelled', whole ? 'cancelled' : 'running']
      );
      assert.ok(controller.signal.aborted);
      assert.equal(workRequest(child, 'start', folder), undefined);
      assert.equal(await pending, null);
      assert.equal(!!workRequest(other, 'start', folder), !whole);
      decisions.abort();
      assert.equal(await sibling, null);
      assert.ok(!sessionOf(child));
      assert.ok(cancel.signal.aborted);
      assert.equal(portReserved(port), false);
      assert.equal(getSet(set.id)?.items[0].state, 'discarded');
      assert.equal(
        (await db.query('select id from chat_questions where id=$1', [child])).rows.length,
        0
      );
      assert.deepEqual(
        (await db.query('select status,proposal from workflow_proposals where id=$1', [child]))
          .rows,
        [{ status: 'declined', proposal: null }]
      );
    }
  );
}
