import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { Session } from '#lib/server/live/session.ts';
import type { RunEnvelope } from '#lib/server/workflows/envelope.ts';
import { useThrowawayHome } from './home.ts';
useThrowawayHome('orchestration-chaos', { scan: true, tmp: true });
await import('./orchestration-git.ts');
const { db, plan, provider, team, mem, access } = await import('./worker-fixture.ts');
const { turnOutcome, withSnapshot, settle, steer } =
  await import('#lib/server/workflows/runner.ts');
const { createWakeQueue, workerNotice, cancelWake } =
  await import('#lib/server/workflows/wakeups.ts');
const { receipt } = await import('#lib/server/workflows/receipt.ts');
const { requireScope, reviewEnvelope } = await import('#lib/server/workflows/envelope.ts');
const { WorkflowError } = await import('#lib/server/workflows/errors.ts');
const {
  envelopePermissions,
  activateWorkerPermissions,
  updateWorkerMode,
  workerMode,
  workerPublishCommand
} = await import('#lib/server/live/worker-grants.ts');
const { checkWrite } = await import('#lib/server/live/write-scope.ts');
const home = process.env.UULI_SCAN_HOME!;
const project = { path: join(home, 'Project'), baseBranch: 'main' };
const auto: RunEnvelope = { ...plan, project, posture: 'auto_worktree', allowLocalPreviews: true };

test('2. Plain prose and observed diff become a completed worker receipt', async (t) => {
  await mem.setSetting('access', access);
  const { id, rows, tasks, run } = await team(t);
  const text = 'Added an image and a regression test.';
  const r = receipt(text);
  r.checks = [
    { name: 'build', source: 'observed', passed: false },
    { name: 'review', passed: true }
  ];
  const snapshot = {
    branch: 'uuli/sample/a',
    commit: 'a'.repeat(40),
    worktreePath: home,
    diffStats: { files: ['icon.png', 'test.js'], added: 6, removed: 1, binary: ['icon.png'] }
  };
  withSnapshot(r, snapshot);
  rows[0].workspace.snapshot = snapshot;
  await settle(db, rows[0], r, turnOutcome({ text }, undefined, false, false));
  const [saved] = await tasks();
  assert.equal(saved.status, 'completed');
  assert.deepEqual(saved.receipt?.diff, snapshot.diffStats);
  const update = JSON.parse(workerNotice(run, saved));
  assert.equal(update.summary, text);
  assert.equal(update.diff.added, 6);
  assert.deepEqual(update.evidence, {
    observedPassed: 0,
    observedFailed: 1,
    reportedPassed: 1,
    reportedFailed: 0
  });
  const queued = JSON.parse(workerNotice(run, { ...saved, status: 'queued', stage_attempt: 2 }));
  assert.equal(queued.evidence, undefined);
  assert.equal(queued.attempt, 2);
  cancelWake(id);
});
test('3. A pending question pauses the same chat and cannot be bypassed by a parent message', async (t) => {
  const { id, run, rows, tasks } = await team(t);
  const text = 'Which size?';
  const r = receipt(text, { guidance: text, outcome: 'blocked' });
  await settle(db, rows[0], r, turnOutcome({ text }, r, true, false));
  const [paused] = await tasks();
  assert.equal(paused.status, 'waiting_user');
  const notice = JSON.parse(workerNotice(run, paused));
  assert.equal(notice.decisionOwner, 'user');
  assert.deepEqual(notice.supportedNextActions, ['wait_for_user']);
  await assert.rejects(steer(db, run, paused, 'guess'), { code: 'worker_busy' });
  await steer(db, run, paused, 'Medium', true);
  const [again] = await tasks();
  assert.equal(again.child_chat_id, rows[0].child_chat_id);
  assert.equal(again.status, 'queued');
  await db.query("update workflow_tasks set status='running' where id=$1", [again.id]);
  await settle(db, again, receipt('Done'), 'completed');
  assert.equal((await tasks())[0].status, 'completed');
  cancelWake(id);
});
test('4. Quota carries an actionable hint and a second approved provider can take over', async (t) => {
  const replacement = { cli: 'codex', profileId: 'backup' };
  const scope = { ...plan, approvedProviders: [provider, replacement] };
  const { run, rows, tasks, id } = await team(t, ['completed', 'running'], undefined, scope);
  const error = new WorkflowError('provider_quota').toJSON();
  await settle(
    db,
    rows[1],
    { ...receipt(error.userMessage), error },
    turnOutcome({ text: '', failed: true }, undefined, false, true)
  );
  const task = (await tasks()).find((t) => t.id === rows[1].id)!;
  assert.equal(task.status, 'paused_quota');
  assert.match(JSON.parse(workerNotice(run, task)).error.modelHint, /another approved provider/);
  assert.doesNotThrow(() => requireScope(scope, replacement, 3, Date.now()));
  cancelWake(id);
});
test('5. Four updates in 200ms debounce into one packet', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sent: string[][] = [];
  const queue = createWakeQueue(
    () => false,
    async (packet, acceptSignal, accepted) => {
      assert.equal(acceptSignal.aborted, false);
      sent.push(packet.entries);
      accepted();
    }
  );
  for (let i = 0; i < 4; i++) {
    t.mock.timers.tick(50);
    queue.enqueueNotice('lead', 'run', String(i), 'receipt ' + i);
  }
  t.mock.timers.tick(1499);
  assert.equal(sent.length, 0);
  t.mock.timers.tick(1);
  assert.deepEqual(sent, [['receipt 0', 'receipt 1', 'receipt 2', 'receipt 3']]);
});
test('6. One reviewed upgrade then an immediate downgrade preserves the live turn', () => {
  const stop = new AbortController();
  const session = {
    id: 'active',
    chat: 'test',
    folder: home,
    worktree: { folder: home, source: project.path, branch: 'uuli/test/a' }
  } as Session;
  const base = { ...auto, posture: 'ask' as const };
  const release = activateWorkerPermissions(
    session,
    envelopePermissions('parent', [], base),
    stop.signal,
    'ask'
  );
  assert.ok(release);
  assert.equal(updateWorkerMode('test', 'auto'), false);
  const reviewed = reviewEnvelope(auto, base, [provider], true);
  assert.equal(updateWorkerMode('test', 'auto', envelopePermissions('parent', [], reviewed)), true);
  assert.equal(workerMode(session), 'auto');
  assert.ok(updateWorkerMode('test', 'plan'));
  assert.equal(workerMode(session), 'plan');
  assert.equal(stop.signal.aborted, false);
  release();
});
test('7. A fourth approved worker can proceed. Other profiles, outside writes and Git publication stay blocked', () => {
  assert.doesNotThrow(() => requireScope(auto, provider, 4, Date.now()));
  assert.throws(() => requireScope(auto, { ...provider, profileId: 'other' }, 4, Date.now()), {
    code: 'permission_denied'
  });
  assert.equal(
    checkWrite(join(home, 'outside.js'), access, [
      { path: project.path, session: true, kind: 'code' }
    ]).ok,
    false
  );
  assert.ok(workerPublishCommand('git push origin main'));
  assert.ok(workerPublishCommand('git -C . commit -m test'));
});
test('8. A busy parent receives the pending packet exactly once as soon as it becomes idle', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let busy = true;
  const packets: string[][] = [];
  const queue = createWakeQueue(
    () => busy,
    async (packet, _signal, accepted) => {
      packets.push(packet.entries);
      accepted();
    }
  );
  queue.enqueueNotice('lead', 'run', 'a', 'finished');
  t.mock.timers.tick(5000);
  assert.equal(packets.length, 0);
  busy = false;
  queue.parentIdle('lead');
  queue.parentIdle('lead');
  assert.deepEqual(packets, [['finished']]);
});
await import('./orchestration-archive.ts');

test('only the parent can sign off after the last assignment settles', async (t) => {
  const { needsFinalReview } = await import('#lib/server/workflows/wakeups.ts');
  const { id, parent, current } = await team(t, ['completed', 'running']);
  const review = (retry = false) => db.transaction((tx) => needsFinalReview(tx, id, parent, retry));
  assert.equal(await review(), false);
  await db.query("update workflow_tasks set status='completed' where run_id=$1", [id]);
  assert.equal(await review(), true);
  assert.equal((await current()).status, 'running');
  assert.equal(await review(true), false);
  assert.equal((await current()).status, 'interrupted');
  assert.equal(await review(), false);
});
