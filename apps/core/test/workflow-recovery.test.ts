import assert from 'node:assert/strict';
import { mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
const root = useThrowawayHome('workflow-recovery', { scan: true });
const { team, access, mem, db, provider, plan } = await import('./worker-fixture.ts');
const { blockedDependencies, recover, settle, resume, cancelRun } =
  await import('#lib/server/workflows/runner.ts');
const { receipt } = await import('#lib/server/workflows/receipt.ts');
const { revokeWorkerPermissions } = await import('#lib/server/live/worker-grants.ts');
await mem.setSetting('access', access);
await mem.setSetting('maxConcurrentWorkers', 0);
test('restart interrupts only orphaned work, preserves completed results and never dispatches automatically', async (t) => {
  const orphan = await team(t, ['completed', 'running', 'queued']);
  const live = await team(t, ['running']);
  const child = live.rows[0].child_chat_id!;
  const branch = { checkout: '/isolated/work', messages: ['Still wanted'] };
  await db.query('update workflow_tasks set workspace=$2 where id=$1', [
    orphan.rows[1].id,
    JSON.stringify(branch)
  ]);
  await recover(db, [child]);
  await recover(db, [child]);
  assert.equal((await live.current()).status, 'running');
  assert.equal((await live.tasks())[0].status, 'running');
  assert.deepEqual(
    (await orphan.tasks()).map((task) => task.status),
    ['completed', 'interrupted', 'interrupted']
  );
  const interrupted = await orphan.current();
  assert.equal(interrupted.status, 'interrupted');
  assert.equal(interrupted.current_stage_index, 1);
  assert.equal(interrupted.version, orphan.run.version + 1);
  assert.deepEqual((await orphan.tasks())[1].workspace, {
    ...branch,
    recovery: { wasQueued: false }
  });
  await settle(db, orphan.rows[1], receipt('Late'), 'completed');
  assert.equal((await orphan.tasks())[1].receipt, null);
  assert.equal(await resume(orphan.id, orphan.run.version, 'Stale'), false);
  revokeWorkerPermissions([orphan.parent]);
  assert.equal(await resume(orphan.id, interrupted.version, 'Stale grant'), false);
  assert.equal((await orphan.current()).status, 'interrupted');
  assert.equal(await resume(orphan.id, interrupted.version, '', undefined, undefined, true), true);
  assert.deepEqual(
    (await orphan.tasks()).map((t) => t.status),
    ['completed', 'queued', 'queued']
  );
  assert.equal(await resume(orphan.id, interrupted.version, '', undefined, undefined, true), false);
});

test('a competing resume claim wins once and old attempts cannot replace a new receipt', async (t) => {
  const a = await team(t, ['running']);
  await recover(db, []);
  const { version } = await a.current();
  const result = await Promise.all([
    resume(a.id, version, 'First'),
    resume(a.id, version, 'Second')
  ]);
  assert.equal(result.filter(Boolean).length, 1);
  const [retry] = await a.tasks();
  assert.equal(retry.stage_attempt, a.rows[0].stage_attempt + 1);
  assert.equal(retry.child_chat_id, a.rows[0].child_chat_id);
  await db.query("update workflow_tasks set status='running' where id=$1", [retry.id]);
  await settle(db, a.rows[0], receipt('Stale'), 'completed');
  assert.equal((await a.tasks())[0].receipt, null);
  await settle(db, retry, receipt('Fresh'), 'completed');
  assert.equal((await a.tasks())[0].receipt?.summary, 'Fresh');
});

test('only an approved replacement profile may resume an exhausted worker', async (t) => {
  const replacement = { cli: 'codex', profileId: 'alternate' };
  const a = await team(t, ['paused_quota'], undefined, {
    ...plan,
    approvedProviders: [provider, replacement]
  });
  await db.query("update workflow_runs set status='paused_quota' where id=$1", [a.id]);
  const task = a.rows[0].id;
  const retry = (profile: string) => resume(a.id, a.run.version, 'Try again', { task, profile });
  assert.equal(await retry('other'), false);
  assert.equal(await retry(replacement.profileId), true);
  const [row] = await a.tasks();
  assert.equal(row.status, 'queued');
  assert.deepEqual(row.target, { ...replacement, mode: 'plan' });
  assert.equal(row.child_chat_id, a.rows[0].child_chat_id);
  assert.deepEqual((await a.current()).stages[0].workers[0].target, row.target);
});

test('cancellation checks parent, tolerates stale versions and refuses a late result after stop', async (t) => {
  const a = await team(t, ['running', 'queued']);
  const { version } = a.run;
  assert.equal(await cancelRun(a.id, version, undefined, 'unrelated'), false);
  assert.equal(await cancelRun(a.id, version - 1), true);
  assert.equal(await cancelRun(a.id, version, undefined, a.parent), true);
  await settle(db, a.rows[0], receipt('Late'), 'completed');
  assert.deepEqual(
    (await a.tasks()).map((task) => task.status),
    ['cancelled', 'cancelled']
  );
  assert.equal((await a.current()).status, 'cancelled');
});

test('a single resume restarts all interrupted assignments and leaves finished work alone', async (t) => {
  const a = await team(t, ['completed', 'running', 'queued', 'running']);
  await recover(db, []);
  const paused = await a.current();
  assert.equal(paused.current_stage_index, 1);
  assert.ok(await resume(a.id, paused.version, 'Review again'));
  const rows = await a.tasks();
  assert.deepEqual(
    rows.map((r) => r.status),
    ['completed', 'queued', 'queued', 'queued']
  );
  assert.deepEqual(
    rows.map((r) => r.stage_attempt),
    [1, 2, 2, 2]
  );
  for (const row of rows.slice(1)) {
    assert.match(row.brief, /Review the rough draft/);
    assert.match(row.brief, /Review again/);
  }
});

for (const expired of [true, false]) {
  test('restart requeues interrupted peers on ' + (expired ? 'renewal' : 'answer'), async (t) => {
    const run = await team(t, ['waiting_user', 'running', 'queued', 'completed']);
    await db.query("update workflow_runs set status='needs_user' where id=$1", [run.id]);
    await recover(db, []);
    const statuses = async () => (await run.tasks()).map((t) => t.status);
    assert.deepEqual(await statuses(), ['waiting_user', 'interrupted', 'interrupted', 'completed']);
    if (expired) {
      revokeWorkerPermissions([run.parent]);
      assert.ok(
        await resume(run.id, (await run.current()).version, '', undefined, undefined, true)
      );
      assert.deepEqual(await statuses(), ['waiting_user', 'queued', 'queued', 'completed']);
    }
    const [task] = run.rows;
    const text = 'Use the garden plan.';
    assert.ok(
      await resume(run.id, (await run.current()).version, text, undefined, {
        task: task.id,
        chat: task.child_chat_id!,
        text
      })
    );
    assert.deepEqual(await statuses(), ['queued', 'queued', 'queued', 'completed']);
    for (const peer of (await run.tasks()).slice(1, 3)) {
      assert.equal(peer.stage_attempt, 2);
      assert.ok(!peer.brief.includes(text));
    }
  });
}

for (const sibling of ['running', 'waiting_user', 'paused_quota'] as const)
  test('quota switch targets the selected task alongside ' + sibling, async (t) => {
    const fallback = { cli: 'codex', profileId: 'alternate' };
    const a = await team(t, [sibling, 'paused_quota'], undefined, {
      ...plan,
      approvedProviders: [provider, fallback]
    });
    if (sibling !== 'running')
      await db.query('update workflow_runs set status=$2 where id=$1', [
        a.id,
        sibling === 'waiting_user' ? 'needs_user' : 'paused_quota'
      ]);
    const task = a.rows[1].id;
    assert.ok(await resume(a.id, a.run.version, 'Continue', { task, profile: fallback.profileId }));
    const rows = await a.tasks();
    assert.equal(rows[0].status, sibling);
    assert.equal(rows[1].status, 'queued');
    assert.equal(rows[1].target.profileId, fallback.profileId);
  });
test('task details list an approved fallback with no assignments', async (t) => {
  const fallback = { cli: 'codex', profileId: 'alternate' };
  const a = await team(t, ['paused_quota'], undefined, {
    ...plan,
    approvedProviders: [provider, fallback]
  });
  const { GET } = await import('../src/routes/api/agents/+server.ts');
  const details = await (
    await GET({ url: new URL('http://localhost/api/agents?details=' + a.rows[0].id) } as Parameters<
      typeof GET
    >[0])
  ).json();
  assert.deepEqual(
    details.profiles.map((p: { id: string }) => p.id),
    ['alternate']
  );
});
test('explicit quota resume permits only this attempt through local backoff', async (t) => {
  const { trackRequest } = await import('#lib/server/ai/health.ts');
  const { workerLimited } = await import('#lib/server/ai/plan-usage.ts');
  const a = await team(t, ['paused_quota']);
  await db.query("update workflow_runs set status='paused_quota' where id=$1", [a.id]);
  trackRequest(access.agent)({ ok: false, why: 'limit' });
  t.after(() => trackRequest(access.agent)({ ok: true }));
  assert.ok(workerLimited(access.agent));
  assert.ok(await resume(a.id, a.run.version, 'Retry'));
  const [task] = await a.tasks();
  assert.equal(
    workerLimited(access.agent, task.workspace.quotaProbe === task.stage_attempt),
    false
  );
  assert.ok(workerLimited(access.agent));
});

test('restart clears only orphaned file reviews and records interruption once', async (t) => {
  const a = await team(t, ['waiting_user']);
  await db.query("update workflow_runs set status='needs_user' where id=$1", [a.id]);
  await db.query(
    'update workflow_tasks set workspace=workspace||\'{"fileReview":true}\'::jsonb where run_id=$1',
    [a.id]
  );
  await recover(db, [a.rows[0].child_chat_id!]);
  assert.equal((await a.current()).version, a.run.version);
  await recover(db, []);
  await recover(db, []);
  assert.equal((await a.current()).status, 'interrupted');
  assert.equal('fileReview' in (await a.tasks())[0].workspace, false);
  const events = await db.query<{ kind: string }>(
    "select kind from workflow_events where run_id=$1 and payload->>'reason'='restart' order by kind",
    [a.id]
  );
  assert.deepEqual(
    events.rows.map((e) => e.kind),
    ['run_interrupted', 'worker_interrupted']
  );
});

test('quota recovery invalidates stale actions and preserves an unstarted assignment', async (t) => {
  const a = await team(t, ['paused_quota', 'queued', 'running']);
  await db.query(
    "update workflow_runs set status='paused_quota',current_stage_index=0 where id=$1",
    [a.id]
  );
  await db.query('update workflow_tasks set child_chat_id=null where id=$1', [a.rows[1].id]);
  await recover(db, []);
  const paused = await a.current();
  assert.equal(paused.version, a.run.version + 1);
  assert.equal(await resume(a.id, a.run.version, 'stale'), false);
  assert.ok(await resume(a.id, paused.version, 'Retry quota'));
  const rows = await a.tasks();
  assert.deepEqual(
    rows.map((r) => r.status),
    ['queued', 'queued', 'queued']
  );
  assert.equal(rows[1].stage_attempt, 1);
  assert.equal(rows[1].brief, a.rows[1].brief);
  assert.equal(rows[1].workspace.recovery, undefined);
  assert.equal(rows[2].brief, a.rows[2].brief);
});

test('a revoked sibling needs explicit renewal before any task can restart', async (t) => {
  const a = await team(t, ['running', 'running']);
  const { saveWake, recoverWakes } = await import('#lib/server/workflows/wake-store.ts');
  const pending = await db.transaction((tx) =>
    saveWake(tx, a.parent, a.id, a.rows[1].id, 'Progress before restart')
  );
  assert.ok(pending);
  revokeWorkerPermissions([a.rows[1].child_chat_id!]);
  await recover(db, []);
  const { version } = await a.current();
  assert.equal(
    (await recoverWakes(db)).some((w) => w.id === pending),
    false
  );
  assert.equal(await resume(a.id, version, ''), false);
  assert.deepEqual(
    (await a.tasks()).map((r) => r.status),
    ['interrupted', 'interrupted']
  );
  const renew = () => resume(a.id, version, '', undefined, undefined, true);
  assert.equal((await Promise.all([renew(), renew()])).filter(Boolean).length, 1);
  assert.deepEqual(
    (await a.tasks()).map((r) => [r.status, r.stage_attempt]),
    a.rows.map((r) => ['queued', r.stage_attempt + 1])
  );
});

test('blocked dependencies distinguish reusable shared work and cancellation', async (t) => {
  const a = await team(t, ['failed', 'cancelled', 'queued']);
  const [failed, cancelled, queued] = a.rows;
  const stage = a.run.stages[2];
  stage.dependsOn = [failed.id, cancelled.id];
  const blocked = () => blockedDependencies(a.run, a.rows);
  assert.deepEqual(blocked(), [{ workerId: queued.id, blockedBy: stage.dependsOn }]);
  stage.sharedWithWorkerId = failed.id;
  failed.workspace.checkout = '/saved';
  assert.deepEqual(blocked(), [{ workerId: queued.id, blockedBy: [cancelled.id] }]);
});

test('restart closes orphan sessions without revoking siblings or restoring revoked access', async (t) => {
  const { startSession, sessionOf } = await import('#lib/server/live/session.ts');
  const { workerPermissionsCurrent } = await import('#lib/server/live/worker-grants.ts');
  const a = await team(t, ['running', 'running']);
  const grant = a.run.stages[0].permissions!;
  const [first, second] = a.rows.map((row) => row.child_chat_id!);
  for (const child of [first, second]) {
    const folder = join(realpathSync(root), 'home', child);
    mkdirSync(join(folder, '.git'), { recursive: true });
    assert.ok(startSession(child, folder, access).ok);
  }
  revokeWorkerPermissions([second]);
  assert.equal(workerPermissionsCurrent(grant, first), true);
  await recover(db, []);
  assert.equal(sessionOf(first), null);
  assert.equal(sessionOf(second), null);
  assert.equal(workerPermissionsCurrent(grant, first), true);
  assert.equal(workerPermissionsCurrent(grant, second), false);
});

test('nine completed workers and one stopped worker stay quiet across restarts', async (t) => {
  const a = await team(t, [...Array<'completed'>(9).fill('completed'), 'cancelled']);
  const before = await a.tasks();
  await recover(db, []);
  await recover(db, []);
  assert.equal((await a.current()).status, 'completed');
  assert.deepEqual(await a.tasks(), before);
  assert.equal(
    (
      await db.query(
        "select 1 from workflow_events where run_id=$1 and kind in ('run_interrupted','parent_summary')",
        [a.id]
      )
    ).rows.length,
    0
  );
});

test('mark done closes only the reviewed pause without renewing access', async (t) => {
  const { markDone } = await import('#lib/server/workflows/runner.ts');
  const a = await team(t, ['completed', 'running']);
  assert.equal(await markDone(a.id, a.run.version), false);
  await recover(db, []);
  revokeWorkerPermissions([a.parent]);
  const { version } = await a.current();
  assert.equal(await markDone(a.id, version - 1), false);
  assert.ok(await markDone(a.id, version));
  await recover(db, []);
  assert.equal((await a.current()).status, 'completed');
  assert.deepEqual(
    (await a.tasks()).map((t) => t.status),
    ['completed', 'cancelled']
  );
});
