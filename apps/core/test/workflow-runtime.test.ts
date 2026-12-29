import assert from 'node:assert/strict';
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
  } finally {
    cancelWake(a.id);
    trackRequest(agent)({ ok: true });
  }
});
