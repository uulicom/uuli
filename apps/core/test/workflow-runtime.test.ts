import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { useThrowawayHome } from './home.ts';
import { ownAxes } from './fake-embed.ts';
useThrowawayHome('workflow-runtime', { scan: true });
const { db, mem, team, parentTurn, plan, provider, access } = await import('./worker-fixture.ts');
const { fakeCli } = await import('./fake-cli.ts');
const { toolThrough } = await import('./tool-notes.ts');
const { useCliRunner } = await import('#lib/server/ai/run.ts');
const { workflowUsage } = await import('#lib/server/ai/ledger.ts');
const { drain, workerCapacity, queueIdle, turnOutcome } =
  await import('#lib/server/workflows/runner.ts');
const { orchestration } = await import('#lib/server/workflows/tools.ts');
const { createFolder } = await import('#lib/server/chat-folders.ts');
const { folderKey } = await import('#lib/server/folder-defaults.ts');
const { cancelWake } = await import('#lib/server/workflows/wakeups.ts');
const { permitAsks } = await import('#lib/server/ai/permits.ts');
const models = await import('@uuli/models');
models.useEmbedder(ownAxes());
models.useReactor(async () => null);
after(() => {
  useCliRunner(null);
  models.useEmbedder(null);
  models.useReactor(null);
});
await mem.setSetting('access', access);
async function until(predicate: () => boolean) {
  for (let i = 0; i < 500; i++) {
    if (predicate()) return;
    await delay(10);
  }
  assert.fail('Worker queue did not reach the expected state.');
}
test('six workers can start by default and a seventh waits for capacity', async (t) => {
  const { GET } = await import('../src/routes/api/agents/+server.ts');
  const { initialAccess } = await import('#lib/permits/run-access.ts');
  const response = await GET({
    url: new URL('http://localhost/api/agents?worker-limit')
  } as Parameters<typeof GET>[0]);
  assert.equal(await response.json(), 6);
  const { maxConcurrency } = initialAccess({}, []);
  assert.equal(maxConcurrency, 6);
  assert.equal(initialAccess({ maxWorkers: 3 }, []).maxConcurrency, 3);
  const run = await team(t, Array(7).fill('queued'), undefined, { ...plan, maxConcurrency: 7 });
  const gate = Promise.withResolvers<void>();
  const started = new Set<string>();
  useCliRunner(
    fakeCli(async () => {
      const task = workflowUsage.getStore()?.taskId;
      if (task) {
        started.add(task);
        await gate.promise;
      }
      return { text: 'Checked.' };
    }).runner
  );
  try {
    await drain();
    await until(() => started.size === 6);
    assert.equal(workerCapacity().active, 6);
    assert.equal((await run.tasks()).filter((task) => task.status === 'queued').length, 1);
  } finally {
    gate.resolve();
  }
  await until(() => started.size === 7 && workerCapacity().active === 0);
  cancelWake(run.id);
  await until(queueIdle);
});

test('the queue observes the global and folder caps, records worker usage and settles prose without a report tool', async (t) => {
  const folder = (await createFolder('Orchard'))!.id;
  await mem.setSetting(folderKey(folder), { maxConcurrentWorkers: 1 });
  await mem.setSetting('maxConcurrentWorkers', 2);
  const a = await team(t, ['queued', 'queued'], undefined, plan, folder);
  const b = await team(t, ['queued', 'queued']);
  const seen: string[] = [];
  const gate = Promise.withResolvers<void>();
  useCliRunner(
    fakeCli(async () => {
      const task = workflowUsage.getStore()?.taskId;
      if (!task) return { text: 'Summary.' };
      seen.push(task);
      await gate.promise;
      return { text: 'All checked.' };
    }).runner
  );
  try {
    await Promise.all([drain(), drain()]);
    await until(() => seen.length === 2);
    assert.equal(workerCapacity().active, 2);
    assert.equal(workerCapacity().perFolder.get(folder), 1);
    assert.equal((await a.tasks()).filter((task) => task.status === 'queued').length, 1);
    assert.equal((await b.tasks()).filter((task) => task.status === 'queued').length, 1);
  } finally {
    gate.resolve();
  }
  await until(() => seen.length === 4 && workerCapacity().active === 0);
  for (const run of [a, b]) {
    cancelWake(run.id);
    const tasks = await run.tasks();
    assert.ok(
      tasks.every((task) => task.status === 'completed' && task.receipt?.summary === 'All checked.')
    );
    assert.deepEqual(
      new Set(
        (
          await db.query<{ task_id: string }>('select task_id from egress where run_id=$1', [
            run.id
          ])
        ).rows.map((row) => row.task_id)
      ),
      new Set(tasks.map((task) => task.id))
    );
  }
  assert.equal(new Set(seen).size, 4);
  await until(queueIdle);
});
test('Try again requeues a failed teammate and reports the retry through the same plan', async (t) => {
  const { getChat } = await import('#lib/server/chats.ts');
  const { POST } = await import('../src/routes/api/chats/[id]/+server.ts');
  const { sidebarRuns } = await import('#lib/server/workflows/sidebar.ts');
  const a = await team(t, ['queued', 'queued']);
  const gate = Promise.withResolvers<void>();
  const calls: string[] = [];
  await mem.setSetting('maxConcurrentWorkers', 2);
  useCliRunner(
    fakeCli(async () => {
      const turn = workflowUsage.getStore();
      if (!turn?.taskId) return { text: 'Summary.' };
      calls.push(turn.taskId);
      if (turn.stageAttempt === 1) return { code: 1 };
      await gate.promise;
      return { text: 'Checked after signing in.' };
    }).runner
  );
  await drain();
  await until(() => calls.length >= 2 && workerCapacity().active === 0);
  cancelWake(a.id);
  assert.deepEqual(
    (await a.tasks()).map((t) => t.status),
    ['failed', 'failed']
  );
  const ids = a.rows.map((task) => task.child_chat_id!);
  const failures = await Promise.all(ids.map(async (id) => (await getChat(id))!.messages.at(-1)!));
  const retry = (i: number) =>
    POST({
      params: { id: ids[i] },
      request: new Request('http://localhost/api/chats/' + ids[i], {
        method: 'POST',
        headers: { Prefer: 'respond-async' },
        body: JSON.stringify({ again: failures[i].id })
      })
    } as Parameters<typeof POST>[0]);
  try {
    await mem.setSetting('maxConcurrentWorkers', 0);
    const { retryWorker } = await import('#lib/server/workflows/runner.ts');
    const card = (await getChat(ids[0]))!.messages.at(-2)!.trail!.handoff!;
    assert.equal(await retryWorker(ids[1], card), false);
    assert.equal(await retryWorker(ids[0], { ...card, attempt: 0 }), false);
    await db.query("update workflow_runs set status='cancelled' where id=$1", [a.id]);
    await assert.rejects(retry(0), { status: 409 });
    await db.query("update workflow_runs set status='running' where id=$1", [a.id]);
    await db.query('update workflow_tasks set target=target||$2::jsonb where id=$1', [
      card.taskId,
      JSON.stringify({ profileId: 'other' })
    ]);
    await assert.rejects(retry(0), { status: 409 });
    await db.query('update workflow_tasks set target=$2 where id=$1', [
      card.taskId,
      JSON.stringify(a.rows[0].target)
    ]);
    for (const i of [0, 1]) {
      assert.equal(failures[i].failed, true);
      assert.equal((await retry(i)).status, 202);
      await assert.rejects(retry(i), { status: 409 });
    }
    assert.deepEqual(
      (await a.tasks()).map((t) => t.status),
      ['queued', 'queued']
    );
    await mem.setSetting('maxConcurrentWorkers', 2);
    await drain();
    await until(() => calls.length === 4);
    const runs = await sidebarRuns(db, { ...workerCapacity(), limit: 2 }, ids[0]);
    const plan = runs.find((r) => r.id === a.id)!;
    assert.deepEqual(
      plan.stages.map((s) => s.attempts.at(-1)?.status),
      ['running', 'running']
    );
  } finally {
    await mem.setSetting('maxConcurrentWorkers', 2);
    gate.resolve();
  }
  await until(() => workerCapacity().active === 0);
  cancelWake(a.id);
  const done = await a.tasks();
  assert.deepEqual(
    done.map((t) => t.child_chat_id),
    ids
  );
  assert.ok(
    done.every(
      (t) =>
        t.status === 'completed' &&
        t.stage_attempt === 2 &&
        t.receipt?.summary === 'Checked after signing in.'
    )
  );
  assert.equal(calls.length, 4);
});
test('a parent message to a live worker keeps the in-flight turn and reuses its chat exactly once', async (t) => {
  const a = await team(t, ['queued']);
  const turn = await parentTurn(t, a.parent);
  const gate = Promise.withResolvers<void>();
  const prompts: string[] = [];
  useCliRunner(
    fakeCli(async (run) => {
      if (!workflowUsage.getStore()?.taskId) return { text: 'Summary.' };
      prompts.push(JSON.stringify([run.input, run.args, run.chatInput]));
      await gate.promise;
      return { text: 'Draft number ' + prompts.length };
    }).runner
  );
  try {
    await drain();
    await until(() => prompts.length === 1);
    const result = await orchestration(turn, 'message_worker', {
      workerId: a.rows[0].id,
      message: 'Check the west field.'
    });
    assert.ok(!result.refused);
    assert.equal((await a.tasks())[0].status, 'running');
    assert.equal(prompts.length, 1);
  } finally {
    gate.resolve();
  }
  await until(() => prompts.length === 2 && workerCapacity().active === 0);
  cancelWake(a.id);
  const [done] = await a.tasks();
  assert.equal(done.status, 'completed');
  assert.equal(done.stage_attempt, 2);
  assert.equal(done.child_chat_id, a.rows[0].child_chat_id);
  assert.equal(done.receipt?.summary, 'Draft number 2');
  assert.match(prompts[1], /Check the west field/);
  assert.doesNotMatch(prompts[0], /Check the west field/);
  assert.deepEqual(permitAsks(), []);
});

function orchardRepo() {
  const path = mkdtempSync(join(realpathSync(process.env.UULI_SCAN_HOME!), 'Orchard'));
  const git = (...args: string[]) =>
    execFileSync('/usr/bin/git', ['-C', path, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git(
    '-c',
    'user.name=Garden',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '--allow-empty',
    '-qm',
    'Base'
  );
  return { path, git };
}

test('a queued reviewer forks the replacement’s commit instead of the failed worker’s checkout', async (t) => {
  const { worktreeMissing } = await import('#lib/server/live/worktree.ts');
  if (worktreeMissing() || process.platform === 'win32') return t.skip('Needs native Git');
  const { sessionOf } = await import('#lib/server/live/session.ts');
  const { projectKey } = await import('#lib/server/folder-defaults.ts');
  const { path } = orchardRepo();
  await mem.setSetting('access', { ...access, liveWrites: true });
  t.after(async () => {
    await mem.setSetting('access', access);
  });
  const a = await team(t, ['failed', 'queued'], undefined, {
    ...plan,
    project: { path, baseBranch: 'main' },
    posture: 'auto_worktree'
  });
  await mem.setSetting(projectKey(a.parent), path);
  const [failed, review] = a.run.stages;
  review.dependsOn = [failed.id];
  review.fromWorkerId = failed.id;
  review.workspace.fromStageId = failed.id;
  await db.query('update workflow_runs set stages=$2 where id=$1', [
    a.id,
    JSON.stringify(a.run.stages)
  ]);
  await db.query('update workflow_tasks set workspace=$2 where id=$1', [
    review.id,
    JSON.stringify(review.workspace)
  ]);
  const turn = await parentTurn(t, a.parent);
  let reviewed: string | undefined;
  useCliRunner(
    fakeCli(async () => {
      const taskId = workflowUsage.getStore()?.taskId;
      if (!taskId) return { text: 'Summary.' };
      const task = (await a.tasks()).find((row) => row.id === taskId)!;
      const session = sessionOf(task.child_chat_id!)!;
      if (taskId === review.id) reviewed = session.worktree!.initial;
      else writeFileSync(join(session.folder, 'notes.txt'), 'New draft');
      return { text: 'Done.' };
    }).runner
  );
  const result = await orchestration(turn, 'spawn_worker', {
    who: 'builtin-builder',
    task: 'Prepare a new draft.',
    mode: 'auto',
    replacesWorkerId: failed.id
  });
  assert.ok(!result.refused && !result.waiting, JSON.stringify(result));
  const { workerId } = JSON.parse(result.lines[0].passage!.passage);
  await until(queueIdle);
  const run = await a.current();
  assert.equal(run.stages[1].fromWorkerId, workerId);
  const rows = await a.tasks();
  assert.equal(rows[1].workspace.fromStageId, workerId);
  assert.equal(rows[1].status, 'completed', JSON.stringify(rows.map((t) => t.receipt)));
  assert.ok(reviewed);
  assert.equal(reviewed, rows.find((t) => t.id === workerId)!.workspace.snapshot!.commit);
  const { staleInputs } = await import('#lib/server/workflows/tools.ts');
  assert.equal(rows[1].workspace.inputs?.find((i) => i.workerId === workerId)?.commit, reviewed);
  assert.deepEqual(staleInputs(rows[1], rows), []);
  rows.find((t) => t.id === workerId)!.stage_attempt++;
  assert.deepEqual(staleInputs(rows[1], rows), [workerId]);
});

test('a finished worker can return to its checkout after success or failure until explicitly stopped', async (t) => {
  const { worktreeMissing } = await import('#lib/server/live/worktree.ts');
  if (worktreeMissing() || process.platform === 'win32') return t.skip('Needs native Git');
  const { sessionOf } = await import('#lib/server/live/session.ts');
  const { workerMode, workerPermissionsCurrent } =
    await import('#lib/server/live/worker-grants.ts');
  const { projectKey } = await import('#lib/server/folder-defaults.ts');
  const { setRunMode } = await import('#lib/server/workflows/modes.ts');
  const { path, git } = orchardRepo();
  await mem.setSetting('access', { ...access, liveWrites: true });
  t.after(async () => {
    await mem.setSetting('access', access);
  });
  const a = await team(t, ['queued'], undefined, {
    ...plan,
    project: { path, baseBranch: 'main' },
    posture: 'auto_worktree'
  });
  await mem.setSetting(projectKey(a.parent), path);
  await setRunMode({ runId: a.id, version: a.run.version, mode: 'auto' });
  const turn = await parentTurn(t, a.parent);
  const { id: workerId, child_chat_id: child } = a.rows[0];
  assert.ok(child);
  const sessions = new Set<string>();
  useCliRunner(
    fakeCli(async () => {
      if (workflowUsage.getStore()?.taskId !== workerId) return { text: 'Summary.' };
      const current = sessionOf(child)!;
      assert.equal(workerMode(current), 'auto');
      sessions.add(current.id);
      if (sessions.size === 2) {
        writeFileSync(join(current.folder, 'notes.txt'), 'Partial work');
        return { code: 1 };
      }
      writeFileSync(join(current.folder, 'notes.txt'), 'Pass ' + sessions.size);
      return { text: 'Saved.' };
    }).runner
  );
  await drain();
  let checkout: string | undefined;
  for (const attempt of [1, 2, 3]) {
    if (attempt > 1) {
      const result = await orchestration(turn, 'message_worker', {
        workerId,
        message: 'Check again.'
      });
      assert.ok(!result.refused, JSON.stringify(result));
    }
    await until(() => sessions.size === attempt && workerCapacity().active === 0);
    cancelWake(a.id);
    const [done] = await a.tasks();
    assert.equal(done.status, attempt === 2 ? 'failed' : 'completed', JSON.stringify(done.receipt));
    assert.equal(done.stage_attempt, attempt);
    assert.equal(sessions.size, attempt);
    assert.equal(sessionOf(child), null);
    checkout ??= done.workspace.checkout;
    assert.ok(checkout);
    assert.equal(done.workspace.checkout, checkout);
    for (const evidence of ['file', 'diff']) {
      const proof = await orchestration(turn, 'check_workers', {
        runId: a.id,
        resultFor: workerId,
        attempt,
        evidence,
        paths: ['notes.txt']
      });
      assert.match(
        JSON.stringify(proof),
        attempt === 2 ? /Partial work/ : new RegExp('Pass ' + attempt)
      );
    }

    if (attempt === 2) {
      const proof = await orchestration(turn, 'check_workers', {
        runId: a.id,
        resultFor: workerId,
        attempt,
        evidence: 'diff',
        sinceCommit: done.workspace.snapshot!.commit,
        paths: ['notes.txt']
      });
      assert.match(JSON.stringify(proof), /-Pass 1/);
      assert.ok(done.receipt?.changedFiles.some((f) => f.path === 'notes.txt'));
      const { workerNotice } = await import('#lib/server/workflows/wakeups.ts');
      const recovery = JSON.parse(workerNotice(a.run, done)).recovery;
      assert.equal(recovery.recordedFiles, 1);
      assert.equal(recovery.hasCheckoutRecord, true);
      assert.equal(recovery.unstarted, false);
      assert.equal(git('show', done.workspace.snapshot!.commit + ':notes.txt'), 'Pass 1');
    }
    if (attempt !== 2)
      assert.equal(git('show', done.workspace.snapshot!.commit + ':notes.txt'), 'Pass ' + attempt);
  }
  const grant = (await a.current()).stages[0].permissions!;
  assert.equal(workerPermissionsCurrent(grant, child), true);
  const stop = await orchestration(turn, 'control_workers', {
    action: 'stop',
    workerIds: [workerId]
  });
  assert.ok(!stop.refused);
  assert.equal(workerPermissionsCurrent(grant, child), false);
  const blocked = await orchestration(turn, 'message_worker', {
    workerId,
    message: 'Check again.'
  });
  assert.ok(blocked.refused);
  const [preserved] = await a.tasks();
  assert.equal(preserved.status, 'completed');
  assert.equal(preserved.stage_attempt, 3);
});

test('a worker can return a parent action without starting a command or asking the user', async (t) => {
  const a = await team(t, ['queued']);
  const summary = 'Check the signing environment.';
  useCliRunner(
    fakeCli(async (run) => {
      if (workflowUsage.getStore()?.taskId)
        await toolThrough(run, 'report_handoff', {
          outcome: 'failed',
          parentAction: 'request_mac_command',
          summary
        });
      return { text: summary };
    }).runner
  );
  await drain();
  await until(() => workerCapacity().active === 0);
  cancelWake(a.id);
  const [task] = await a.tasks();
  assert.equal(task.status, 'failed');
  assert.equal(task.receipt?.parentAction, 'request_mac_command');
  assert.equal(task.receipt?.summary, summary);
  assert.equal(task.receipt?.guidance, undefined);
});

test('a silent provider failure is actionable and a structured review survives a lost final message', async (t) => {
  const a = await team(t, ['queued', 'queued']);
  const [one, two] = a.rows;
  const label = 'The pears need more room.';
  const limits: number[] = [];
  useCliRunner(
    fakeCli(async (run) => {
      const id = workflowUsage.getStore()?.taskId;
      if (!id) return { text: 'Summary.' };
      limits.push(run.turnTime?.idleLimitMs ?? 0);
      if (id === two.id)
        await toolThrough(run, 'report_handoff', {
          outcome: 'findings',
          summary: label,
          findings: [{ id: 'space', severity: 'blocking', summary: label }]
        });
      return { timedOut: true };
    }).runner
  );
  await drain();
  await until(() => limits.length === 2 && workerCapacity().active === 0);
  cancelWake(a.id);
  assert.ok(limits.every((n) => n > 0));
  const rows = await a.tasks();
  const failed = rows.find((row) => row.id === one.id)!;
  assert.equal(failed.status, 'failed');
  assert.ok(failed.receipt?.error?.modelHint);
  const review = rows.find((row) => row.id === two.id)!;
  assert.equal(review.status, 'completed', JSON.stringify(review.receipt));
  assert.equal(review.receipt?.summary, label);
  assert.equal(review.receipt?.findings?.[0].raisedBy[0], two.agent_id);
});

test('worker completion respects outstanding human decisions, explicit stop and quota loss', () => {
  assert.equal(turnOutcome({ text: 'Done.' }, undefined, false, false), 'completed');
  assert.equal(turnOutcome({ text: 'Done.' }, undefined, true, false), 'waiting_user');
  assert.equal(
    turnOutcome({ text: 'Done.', stopped: true }, { outcome: 'completed' }, false, false),
    'cancelled'
  );
  assert.equal(turnOutcome({ text: '', failed: true }, undefined, false, true), 'paused_quota');
  assert.equal(turnOutcome({ text: '   ' }, undefined, false, false), 'failed');
  assert.equal(
    turnOutcome(
      { text: '', failed: true },
      { summary: 'Sent.', outcome: 'completed' },
      false,
      false
    ),
    'completed'
  );
});
test('the agents API edits saved defaults, refuses a stale launch and preserves previous run snapshots', async (t) => {
  const { POST, GET } = await import('../src/routes/api/agents/+server.ts');
  const read = async () =>
    (
      await GET({
        url: new URL('http://localhost/api/agents?library&folder=' + folder)
      } as Parameters<typeof GET>[0])
    ).json();
  const post = async (body: unknown) =>
    POST({
      request: new Request('http://localhost/api/agents', {
        method: 'POST',
        body: JSON.stringify(body)
      })
    } as Parameters<typeof POST>[0]);
  const folder = (await createFolder('Archive'))!.id;
  const a = await team(t, ['completed'], undefined, plan, folder);

  const before = await read();
  const flow = before.workflows.find((w: { slug: string }) => w.slug === 'ship');
  await post({
    action: 'save',
    workflowId: flow.id,
    name: flow.name,
    slug: flow.slug,
    stages: flow.stages
  });
  await db.query('update workflow_runs set workflow_id=$2 where id=$1', [a.id, flow.id]);
  const snapshot = (await a.current()).stages;
  const save = {
    agentId: 'builtin-builder',
    name: 'New builder',
    slug: 'builder',
    instructions: 'Check the branches',
    profileId: provider.profileId,
    model: '',
    effort: '',
    mode: 'ask'
  };
  await post(save);
  await post({ ...save, instructions: 'Count the apples' });
  const after = await read();
  assert.equal(
    after.agents.find((a: { id: string }) => a.id === 'builtin-builder').instructions,
    'Count the apples'
  );
  await assert.rejects(
    post({
      action: 'launch',
      revision: flow.revision,
      project: '~/Orchard',
      workflowId: flow.id,
      folder,
      items: [{ title: 'Map', start: 1 }],
      agents: before.agents.map((a: { id: string }) => ({ id: a.id, profile: provider.profileId }))
    })
  );
  const stages = structuredClone(flow.stages);
  stages[1].goal = 'Inspect the map';
  await post({
    action: 'save',
    workflowId: flow.id,
    name: 'Updated ship',
    slug: flow.slug,
    stages
  });
  const updated = await read();
  assert.equal(
    updated.workflows.find((w: { slug: string }) => w.slug === 'ship').stages[1].goal,
    'Inspect the map'
  );
  const prior = await mem.db.query<{ goal: string }>(
    "select stages->0->>'goal' as goal from workflow_runs where workflow_id='builtin-ship'"
  );
  assert.ok(prior.rows.every((r) => r.goal !== stages[1].goal));
  assert.deepEqual((await a.current()).stages, snapshot);
});

test('a rejected login reaches the parent as a recoverable failure and prevents repeated calls', async (t) => {
  const { agent } = await import('./worker-fixture.ts');
  const { trackRequest } = await import('#lib/server/ai/health.ts');
  const { workerNotice } = await import('#lib/server/workflows/wakeups.ts');
  await mem.setSetting('maxConcurrentWorkers', 1);
  const a = await team(t, ['queued', 'queued']);
  let requests = 0;
  useCliRunner(
    fakeCli(async () => {
      if (!workflowUsage.getStore()?.taskId) return { text: 'Waiting.' };
      requests++;
      return {
        code: 1,
        stdout: JSON.stringify({
          type: 'result',
          is_error: true,
          error: 'authentication_failed',
          result: 'Private detail.'
        })
      };
    }).runner
  );
  try {
    await drain();
    await until(() => workerCapacity().active === 0);
    await until(queueIdle);
    const rows = await a.tasks();
    for (const row of rows) {
      assert.equal(row.status, 'failed');
      const notice = JSON.parse(workerNotice(a.run, row));
      assert.equal(notice.error.code, 'provider_unavailable');
      assert.match(notice.error.modelHint, /spawn_worker/);
      assert.match(notice.summary, /Claude couldn’t sign in/);
      assert.doesNotMatch(JSON.stringify(notice), /Private detail/);
    }
    assert.equal(requests, 1);
    const { getChat, tryAgain } = await import('#lib/server/chats.ts');
    const child = rows[0].child_chat_id!;
    const failed = (await getChat(child))!.messages.at(-1)!;
    assert.ok(failed.failed);
    const retry = () => tryAgain(child, failed.id, () => {});
    // The simulated parent reply above can also update this profile's health.
    trackRequest(agent)({ ok: false, why: 'sign-in' });
    await assert.rejects(retry(), { status: 409 });
    assert.equal((await a.tasks())[0].stage_attempt, 1);
    trackRequest(agent)({ ok: true });
    useCliRunner(fakeCli(async () => ({ text: 'Reconnected.' })).runner);
    await retry();
    await until(queueIdle);
    const [done] = await a.tasks();
    assert.equal(done.status, 'completed');
    assert.equal(done.stage_attempt, 2);
    assert.equal(done.receipt?.summary, 'Reconnected.');
  } finally {
    cancelWake(a.id);
    trackRequest(agent)({ ok: true });
  }
});
