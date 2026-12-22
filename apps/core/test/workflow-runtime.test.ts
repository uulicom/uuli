import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { useThrowawayHome } from './home.ts';
useThrowawayHome('workflow-runtime', { scan: true, closeMemory: true });

const { memory } = await import('@uuli/memory');
const mem = await memory();
const chats = await import('../src/lib/server/chats.ts');
const models = await import('../src/lib/server/chat-models.ts');
const work = await import('../src/lib/server/live/worktree.ts');
const sessions = await import('../src/lib/server/live/session.ts');
const scope = await import('../src/lib/server/live/write-scope.ts');
const { workers } = await import('../src/lib/server/workflows/active.ts');
const { workflowUsage } = await import('../src/lib/server/ai/ledger.ts');
const { starterAgents } = await import('../src/lib/server/workflows/builtins.ts');
const access = {
  agent: { cli: 'codex' },
  liveReads: true,
  liveWrites: true,
  aiReadsText: true,
  folders: [],
  sources: {}
};
const agents = starterAgents(
  [
    { cli: 'codex', profileId: 'a', mode: 'plan' },
    { cli: 'claude', profileId: 'b', mode: 'plan' }
  ],
  '2026-01-01'
);
const queue = Promise.withResolvers<void>();
const paths = new Map<
  string,
  { id: string; folder: string; worktree: { folder: string; source: string; branch: string } }
>();
const calls: { run: string; stage: string; cli: string; folder: string }[] = [];
function session(chat: string, folder: string) {
  const s = { id: chat, folder, worktree: { folder, source: '~/Orchard', branch: 'test' } };
  paths.set(chat, s);
  return { ok: true, session: s };
}

mock.module('../src/lib/server/live/session.ts', {
  exports: {
    ...sessions,
    sessionOf: (id: string) => paths.get(id),
    startSession: session
  }
});
mock.module('../src/lib/server/live/worktree.ts', {
  exports: {
    ...work,
    beginWork: (id: string) => session(id, 'fixture/' + id),
    preferredBase: () => 'local',
    linked: () => true,
    workflowChanges: async () => ({ changedFiles: [], commits: [] })
  }
});
mock.module('../src/lib/server/live/write-scope.ts', {
  exports: {
    ...scope,
    addable: () => ({ ok: true, kind: 'code', path: '~/Orchard' })
  }
});
mock.module('../src/lib/server/chat-models.ts', {
  exports: {
    ...models,
    catalog: async () => ({
      primary: 'a',
      profiles: [
        { id: 'a', cli: 'codex', label: 'Fixture A', models: [] },
        { id: 'b', cli: 'claude', label: 'Fixture B', models: [] }
      ]
    }),
    validChoice: () => ({ model: '', effort: '' }),
    checkedChoice: async (raw: unknown) => raw,
    chatTarget: async (id: string) => {
      const pick = await mem.getSetting<{ profile: string }>(models.chatChoiceKey(id));
      return { agent: { cli: pick?.profile === 'a' ? 'codex' : 'claude' } };
    }
  }
});
mock.module('../src/lib/server/chats.ts', {
  exports: {
    ...chats,
    say: async (id: string) => {
      const task = workers.get(id)!;
      const usage = workflowUsage.getStore()!;
      assert.equal(usage.taskId, task.task.id);
      calls.push({
        run: usage.runId!,
        stage: usage.stageId!,
        cli: task.task.target.cli,
        folder: paths.get(id)!.folder
      });
      if (usage.stageId === 'review') task.report = { outcome: 'completed', findings: [] };
      await queue.promise;
      return { reply: { text: 'Test result', failed: false } };
    }
  }
});
const { launchBatch } = await import('../src/lib/server/workflows/library.ts');
const { drain, queueIdle } = await import('../src/lib/server/workflows/runtime.ts');
async function until(ok: () => Promise<boolean>) {
  for (let i = 0; i < 200; i++) {
    if (await ok()) return;
    await delay(15);
  }
  const result = await mem.db.query('select stage_id,status from workflow_tasks');
  assert.fail(JSON.stringify(result.rows));
}

test('the queue limits workers and keeps review on the corresponding isolated checkout', async () => {
  await mem.setSetting('access', access);
  await mem.db.exec("insert into chat_folders(id,name) values('orchard','Orchard')");
  await mem.setSetting('folder-defaults:orchard', {
    project: '~/Orchard',
    maxConcurrentWorkers: 2
  });
  await launchBatch(
    {
      folder: 'orchard',
      project: '~/Orchard',
      workflowId: 'builtin-ship',
      agents: agents.map((a) => ({ id: a.id, profile: a.target.profileId })),
      items: Array.from({ length: 5 }, (_, i) => ({ title: 'Map ' + i, start: 1 }))
    },
    agents
  );
  try {
    await Promise.all([drain(), drain()]);
    await until(async () => calls.length === 2);
    assert.equal(
      (await mem.db.query("select id from workflow_tasks where status='queued'")).rows.length,
      3
    );
  } finally {
    queue.resolve();
  }
  await until(
    async () =>
      (await mem.db.query("select id from workflow_runs where status='waiting_gate'")).rows
        .length === 5
  );
  const builds = calls.filter((c) => c.stage === 'build');
  assert.equal(new Set(builds.map((b) => b.folder)).size, 5);
  for (const b of builds) {
    const review = calls.find((c) => c.run === b.run && c.stage === 'review');
    assert.equal(review?.folder, b.folder);
    assert.equal(review?.cli, 'claude');
    assert.equal(b.cli, 'codex');
  }
  await until(async () => queueIdle());
  assert.equal(calls.length, 15);
});

test('the agents API edits saved defaults, refuses a stale launch and preserves previous run snapshots', async () => {
  const { POST, GET } = await import('../src/routes/api/agents/+server.ts');
  const read = async () =>
    (
      await GET({
        url: new URL('http://localhost/api/agents?library&folder=orchard')
      } as Parameters<typeof GET>[0])
    ).json();
  const post = async (body: unknown) =>
    POST({
      request: new Request('http://localhost/api/agents', {
        method: 'POST',
        body: JSON.stringify(body)
      })
    } as Parameters<typeof POST>[0]);
  const before = await read();
  const flow = before.workflows.find((w: { slug: string }) => w.slug === 'ship');
  const save = {
    agentId: 'builtin-builder',
    name: 'New builder',
    slug: 'builder',
    instructions: 'Check the branches',
    profileId: 'a',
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
      folder: 'orchard',
      items: [{ title: 'Map', start: 1 }],
      agents: agents.map((a) => ({ id: a.id, profile: a.target.profileId }))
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
    "select stages->1->>'goal' as goal from workflow_runs where workflow_id='builtin-ship'"
  );
  assert.ok(prior.rows.every((r) => r.goal !== stages[1].goal));
  assert.equal(calls.length, 15);
});

test('two reviewers on a pinned branch share a checkout', async () => {
  const previous = calls.length;
  await launchBatch(
    {
      folder: 'orchard',
      project: '~/Orchard',
      workflowId: 'builtin-pr-review',
      branch: 'fixture@' + 'a'.repeat(40),
      agents: agents.map((a) => ({ id: a.id, profile: a.target.profileId })),
      items: [{ title: 'Review fixture', start: 0 }]
    },
    agents
  );
  await drain();
  await until(async () => queueIdle());
  const turns = calls.slice(previous);
  assert.equal(turns.length, 3);
  assert.equal(new Set(turns.map((t) => t.folder)).size, 1);
  assert.equal(new Set(turns.slice(0, 2).map((t) => t.cli)).size, 2);
});

test('project drift stops dispatch and setup can resume before a checkout exists', async () => {
  const before = calls.length;
  await mem.setSetting('folder-defaults:orchard', { project: '~/Orchard' });
  await launchBatch(
    {
      folder: 'orchard',
      project: '~/Orchard',
      workflowId: 'builtin-ship',
      agents: agents.map((a) => ({ id: a.id, profile: a.target.profileId })),
      items: [{ title: 'Drift fixture', start: 1 }]
    },
    agents
  );
  await mem.setSetting('folder-defaults:orchard', { project: '~/Other' });
  await drain();
  await until(async () => queueIdle());
  assert.equal(calls.length, before);
  const row = (
    await mem.db.query<{
      id: string;
      version: number;
      status: string;
      receipt: { summary: string };
    }>(
      "select r.id,r.version,r.status,t.receipt from workflow_runs r join workflow_tasks t on t.run_id=r.id where r.title='Drift fixture'"
    )
  ).rows[0];
  assert.equal(row.status, 'interrupted');
  assert.match(row.receipt.summary, /approved project/);
  await mem.setSetting('folder-defaults:orchard', { project: '~/Orchard' });
  const { resume } = await import('../src/lib/server/workflows/runtime.ts');
  assert.equal(await resume(row.id, row.version, 'Retry'), true);
  assert.equal(await resume(row.id, row.version, 'Retry'), false);
  await drain();
  await until(async () => queueIdle());
  assert.ok(calls.slice(before).some((c) => c.run === row.id && c.stage === 'build'));
});
