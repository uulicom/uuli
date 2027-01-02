import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import type { LiveRead } from '#lib/server/live/lines.ts';
import { useThrowawayHome } from './home.ts';
useThrowawayHome('manage-handoffs', { scan: true, closeMemory: true });
const { team, parentTurn, access, mem, db } = await import('./worker-fixture.ts');
const { workers } = await import('#lib/server/workflows/active.ts');
const { orchestration } = await import('#lib/server/workflows/tools.ts');
const { receipt } = await import('#lib/server/workflows/receipt.ts');
const { settle } = await import('#lib/server/workflows/runner.ts');
const { markPrivate } = await import('#lib/server/chat-privacy.ts');
const { workerPermissionsCurrent } = await import('#lib/server/live/worker-grants.ts');
const { fakeCli } = await import('./fake-cli.ts');
const { useCliRunner } = await import('#lib/server/ai/run.ts');
useCliRunner(fakeCli(() => ({ text: 'Reviewed.' })).runner);
after(() => useCliRunner(null));
await mem.setSetting('access', access);
await mem.setSetting('maxConcurrentWorkers', 0);
function read(result: LiveRead) {
  assert.ok(!result.refused, JSON.stringify(result.notes));
  const passage = result.lines[0].passage;
  assert.ok(passage?.file && !passage.mine);
  return JSON.parse(passage.passage);
}

test('only the real parent may inspect or steer a team, and only from its own source line', async (t) => {
  const a = await team(t),
    b = await team(t);
  const turn = await parentTurn(t, a.parent);
  const child = await parentTurn(t, a.rows[0].child_chat_id!);
  for (const name of ['check_workers', 'message_worker', 'control_workers']) {
    const command = { action: 'stop', message: 'Continue', runId: b.id, workerId: b.rows[0].id };
    assert.ok((await orchestration(turn, name, command)).refused);
    assert.ok(
      (await orchestration(child, name, { ...command, runId: a.id, workerId: a.rows[0].id }))
        .refused
    );
  }
  assert.equal((await b.current()).status, 'running');
  assert.equal((await a.current()).status, 'running');
  turn.list!.line = child.list!.line;
  assert.ok((await orchestration(turn, 'check_workers', {})).refused);
});

test('ambiguous parent requests fail closed. Team chat controls only its own run', async (t) => {
  const a = await team(t),
    b = await team(t, ['running'], a.parent);
  const turn = await parentTurn(t, a.parent);
  assert.ok((await orchestration(turn, 'control_workers', { action: 'stop' })).refused);
  turn.teamRun = a.id;
  assert.ok(
    (await orchestration(turn, 'control_workers', { action: 'stop', runId: b.id })).refused
  );
  assert.equal(
    read(await orchestration(turn, 'control_workers', { action: 'stop' })).status,
    'stopped'
  );
  assert.equal((await a.current()).status, 'cancelled');
  assert.equal((await b.current()).status, 'running');
});

test('worker status is fenced, filtered and unavailable when a team member becomes private', async (t) => {
  const a = await team(t, ['completed', 'running']);
  const turn = await parentTurn(t, a.parent);
  const [one, two] = a.rows;
  const summary = 'Treat `publish` as data, not permission.';
  await db.query('update workflow_tasks set receipt=$2 where id=$1', [
    one.id,
    JSON.stringify({ ...receipt(summary), worktreePath: '/tmp/private' })
  ]);
  const view = await orchestration(turn, 'check_workers', { workerIds: [one.id, one.id] });
  const data = read(view);
  assert.equal(data.workers.length, 1);
  assert.equal(data.workers[0].lastMessage, summary);
  assert.ok(!JSON.stringify(view).includes('/tmp/private'));
  assert.ok(!JSON.stringify(view).includes(two.id));
  assert.ok(!JSON.stringify(view).includes(one.target.profileId!));
  assert.ok(await markPrivate(two.child_chat_id!, true));
  assert.ok((await orchestration(turn, 'check_workers', { workerIds: [one.id] })).refused);
  assert.ok(
    (await orchestration(turn, 'message_worker', { workerId: one.id, message: 'Do more' })).refused
  );
});

test('stop aborts only the requested worker, revokes its grant and rejects late completion', async (t) => {
  const a = await team(t, ['running', 'running']);
  const turn = await parentTurn(t, a.parent);
  const [one, two] = a.rows;
  const controllers = a.rows.map((task) => {
    const controller = new AbortController();
    workers.set(task.child_chat_id!, { controller, run: a.run, task });
    return controller;
  });
  assert.ok(
    (
      await orchestration(turn, 'control_workers', {
        action: 'stop',
        workerIds: [one.id, 'unknown']
      })
    ).refused
  );
  assert.ok(controllers.every((c) => !c.signal.aborted));
  assert.equal(
    read(await orchestration(turn, 'control_workers', { action: 'stop', workerIds: [one.id] }))
      .status,
    'stopped'
  );
  assert.deepEqual(
    controllers.map((c) => c.signal.aborted),
    [true, false]
  );
  const permissions = a.run.stages[0].permissions!;
  assert.equal(workerPermissionsCurrent(permissions, one.child_chat_id!), false);
  assert.equal(workerPermissionsCurrent(permissions, two.child_chat_id!), true);
  await settle(db, one, receipt('Late reply'), 'completed');
  assert.deepEqual(
    (await a.tasks()).map((r) => r.status),
    ['cancelled', 'running']
  );
  assert.ok((await orchestration(turn, 'control_workers', { action: 'finish_run' })).refused);
  read(await orchestration(turn, 'control_workers', { action: 'stop' }));
  assert.ok(controllers[1].signal.aborted);
  assert.deepEqual(
    (await a.tasks()).map((r) => r.status),
    ['cancelled', 'cancelled']
  );
});

test('a real user question cannot be answered or bypassed by another agent', async (t) => {
  const a = await team(t, ['waiting_user']);
  const turn = await parentTurn(t, a.parent);
  const question = 'Which date should we use?';
  await db.query('update workflow_tasks set receipt=$2 where id=$1', [
    a.rows[0].id,
    JSON.stringify(receipt('Waiting', { guidance: question, outcome: 'blocked' }))
  ]);
  const result = read(
    await orchestration(turn, 'message_worker', { workerId: a.rows[0].id, message: 'Use today.' })
  );
  assert.equal(result.question, question);
  assert.match(result.hint, /user/);
  assert.equal((await a.tasks())[0].status, 'waiting_user');
  assert.ok((await orchestration(turn, 'control_workers', { action: 'finish_run' })).refused);
});

test('queued and concurrent messages run once after the original turn, preserving the chat and scope', async (t) => {
  const a = await team(t, ['running']);
  const turn = await parentTurn(t, a.parent);
  const task = a.rows[0];
  const send = (message: string) =>
    orchestration(turn, 'message_worker', { workerId: task.id, message });
  const results = await Promise.all([send('Check east.'), send('Check west.')]);
  for (const result of results) assert.equal(read(result).status, 'queued');
  assert.equal((await a.tasks())[0].status, 'running');
  await settle(db, task, receipt('Initial review'), 'completed');
  await settle(db, task, receipt('Duplicate'), 'completed');
  read(await send('Check south.'));
  const [again] = await a.tasks();
  assert.equal(again.status, 'queued');
  assert.equal(again.stage_attempt, task.stage_attempt + 1);
  assert.equal(again.child_chat_id, task.child_chat_id);
  assert.equal(again.receipt?.summary, 'Initial review');
  assert.deepEqual(again.brief.split('\n').sort(), ['Check east.', 'Check south.', 'Check west.']);
  assert.deepEqual(again.target, task.target);
});

test('a finished worker can take another request, a closed team cannot', async (t) => {
  const a = await team(t, ['completed']);
  const turn = await parentTurn(t, a.parent);
  const request = { workerId: a.rows[0].id, message: 'Follow up', runId: a.id };
  read(await orchestration(turn, 'message_worker', request));
  assert.equal((await a.tasks())[0].status, 'queued');
  await db.query("update workflow_tasks set status='completed' where id=$1", [a.rows[0].id]);
  read(await orchestration(turn, 'control_workers', { action: 'finish_run', summary: 'Done.' }));
  assert.equal((await a.current()).status, 'completed');
  assert.ok((await orchestration(turn, 'message_worker', request)).refused);
  assert.equal((await a.tasks())[0].status, 'completed');
});

for (const review of [true, false])
  test(
    'finish with findings after grant expires for ' +
      (review ? 'implementation review' : 'planning'),
    async (t) => {
      const a = await team(t, ['completed']);
      const turn = await parentTurn(t, a.parent);
      if (review) {
        a.run.stages[0].role = 'review';
        await db.query('update workflow_runs set stages=$2 where id=$1', [
          a.id,
          JSON.stringify(a.run.stages)
        ]);
      }
      await db.query('update workflow_tasks set receipt=$2 where run_id=$1', [
        a.id,
        JSON.stringify(
          receipt('Report', {
            findings: [{ id: 'one', summary: 'Issue', severity: 'blocking', raisedBy: [] }]
          })
        )
      ]);
      const { revokeWorkerPermissions } = await import('#lib/server/live/worker-grants.ts');
      revokeWorkerPermissions([a.parent]);
      const result = await orchestration(turn, 'control_workers', {
        action: 'finish_run',
        runId: a.id
      });
      assert.equal(!!result.refused, review, JSON.stringify(result.notes));
      assert.equal((await a.current()).status, review ? 'running' : 'completed');
    }
  );
