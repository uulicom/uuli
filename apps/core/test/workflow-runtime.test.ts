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
let onWorker: ((id: string) => Promise<void>) | undefined;
let cycle: 'warm' | 'switched' | undefined;
const passes: { chat: string; prompt: string; delta?: string[] }[] = [];
let queue = Promise.withResolvers<void>();
let missingProfile = false;
let approved = false;
const defaults = await import('../src/lib/server/folder-defaults.ts');
const restored = { saved: { scope: 'folder', identity: 'approved' }, direct: false };
mock.module('../src/lib/server/folder-defaults.ts', {
  exports: {
    ...defaults,
    developerFolderById: (...args: Parameters<typeof defaults.developerFolderById>) =>
      approved ? restored : defaults.developerFolderById(...args),
    developerFolder: (...args: Parameters<typeof defaults.developerFolder>) =>
      approved ? restored : defaults.developerFolder(...args)
  }
});
let preferred = () => 'local';
const openings: { chat: string; mode: string }[] = [];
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

let idleBuilder: string | undefined;
const previews = await import('../src/lib/server/live/dev-server.ts');
mock.module('../src/lib/server/live/dev-server.ts', {
  exports: {
    ...previews,
    previewRows: () =>
      [...paths.keys()]
        .filter((chat) => chat !== idleBuilder)
        .flatMap((chat) => [
          { session: chat, chat, port: 4602, ready: true, service: 'Ready', launchUrl: '/fixture' },
          { session: chat, chat, port: 4603, ready: false },
          { session: 'expired', chat, port: 4604, ready: true },
          { session: chat, chat, port: 4605, ready: true, launchUrl: 'https://outside.example' }
        ])
  }
});
mock.module('../src/lib/server/live/session.ts', {
  exports: {
    ...sessions,
    setPreset: () => approved,
    sessionOf: (id: string) => paths.get(id),
    stopSession: (id: string) => paths.delete(id),
    startSession: session
  }
});
mock.module('../src/lib/server/live/worktree.ts', {
  exports: {
    ...work,
    beginWork: (id: string, _source: string, mode: string) => {
      openings.push({ chat: id, mode });
      return session(id, 'fixture/' + id);
    },
    preferredBase: () => preferred(),
    linked: () => true,
    snapshotWorktreeTree: async () => (cycle ? 'tree' : undefined),
    diffWorktreeTrees: async () =>
      cycle ? { files: ['hedge.ts'], patch: '+ fix spacing', truncated: false } : undefined,
    workflowChanges: async () => ({
      changedFiles: cycle ? [{ path: 'hedge.ts' }, { path: 'pear.ts' }] : [],
      commits: []
    })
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
    checkedChoice: async (raw: unknown) => {
      if (missingProfile) throw Error('fixture-private-detail');
      return raw;
    },
    workerTarget: async (_agent: unknown, pick: { profile: string }) => ({
      agent: { cli: pick.profile === 'a' ? 'codex' : 'claude' }
    }),
    chatTarget: async (id: string) => {
      const pick = await mem.getSetting<{ profile: string }>(models.chatChoiceKey(id));
      return { agent: { cli: pick?.profile === 'a' ? 'codex' : 'claude' } };
    }
  }
});
mock.module('../src/lib/server/chats.ts', {
  exports: {
    ...chats,
    say: async (
      id: string,
      text: string,
      opts: {
        internalPrompt?: boolean;
        handoff?: import('../src/lib/chats/progress.ts').HandoffCardMeta;
      }
    ) => {
      const task = workers.get(id)!;
      const usage = workflowUsage.getStore()!;
      assert.equal(usage.taskId, task.task.id);
      assert.equal(opts.internalPrompt, true);
      assert.ok(opts.handoff?.prompt?.endsWith(text));
      assert.equal(opts.handoff?.direction, 'incoming');
      await mem.db.query(
        "insert into chat_messages(id,chat_id,role,text,trail) values($1,$2,'you',$3,$4::jsonb)",
        [
          crypto.randomUUID(),
          id,
          text,
          JSON.stringify({ handoff: opts.handoff, internalPrompt: true })
        ]
      );
      calls.push({
        run: usage.runId!,
        stage: usage.stageId!,
        cli: task.task.target.cli,
        folder: paths.get(id)?.folder ?? 'none'
      });
      if (usage.stageId === 'build' && !idleBuilder) {
        idleBuilder = id;
        await mem.setSetting('chat-worktree:' + id, paths.get(id)!.worktree);
      }
      if (usage.stageId === 'review') task.report = { outcome: 'completed', findings: [] };
      if (cycle && ['build', 'review'].includes(task.task.stage_id)) {
        passes.push({ chat: id, prompt: opts.handoff!.prompt!, delta: opts.handoff?.deltaFiles });
        await mem.setSetting(defaults.treeKey(id), paths.get(id)!.worktree);
        const defect = {
          id: 'builtin-reviewer/spacing',
          severity: 'blocking' as const,
          raisedBy: [],
          summary: 'Spacing defect',
          file: 'hedge.ts'
        };
        if (task.task.stage_id === 'review' && task.task.stage_attempt === 1) {
          task.report = { outcome: 'findings', findings: [defect] };
          if (cycle === 'switched')
            await mem.setSetting(models.chatChoiceKey(passes[0].chat), { profile: 'b' });
        }
        if (task.task.stage_id === 'build' && task.task.stage_attempt === 2)
          task.report = {
            outcome: 'completed',
            summary: 'Repaired spacing',
            findings: [{ ...defect, resolution: { status: 'fixed' } }]
          };
        if (task.task.stage_id === 'build')
          task.report = {
            ...task.report,
            checks: [
              {
                name: 'Lint pass ' + task.task.stage_attempt,
                passed: true,
                detail: 'Private fixture log'
              }
            ]
          };
      }
      await onWorker?.(id);
      await queue.promise;
      return { reply: { text: 'Test result', failed: false } };
    }
  }
});
const ai = await import('../src/lib/server/ai/call.ts');
mock.module('../src/lib/server/ai/call.ts', {
  exports: { ...ai, callAi: async () => ({ ok: true, value: 'Summary fixture' }) }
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
    const { GET, POST } = await import('../src/routes/api/agents/+server.ts');
    const sidebar = async () => {
      const data = await (
        await GET({ url: new URL('http://localhost/api/agents?sidebar') } as Parameters<
          typeof GET
        >[0])
      ).json();
      return data.runs as import('../src/lib/chats/sidebar-runs.ts').SidebarRun[];
    };
    const setLimit = (limit: number, folderId?: string) =>
      POST({
        request: new Request('http://localhost/api/agents', {
          method: 'POST',
          body: JSON.stringify({ action: 'worker-limit', limit, folderId })
        })
      } as Parameters<typeof POST>[0]);
    const globalLimit = async () =>
      (
        await GET({ url: new URL('http://localhost/api/agents?worker-limit') } as Parameters<
          typeof GET
        >[0])
      ).json();
    assert.equal(await globalLimit(), 3);
    const initial = await sidebar();
    assert.equal(initial.length, 5);
    assert.equal(initial.filter((r) => !r.child).length, 3);
    for (const run of initial.filter((r) => !r.child))
      assert.deepEqual(run.waitReason, {
        kind: 'concurrency_folder',
        active: 2,
        limit: 2,
        folderId: 'orchard'
      });
    await assert.rejects(setLimit(17));
    await assert.rejects(setLimit(0, 'orchard'));
    await setLimit(5, 'orchard');
    assert.deepEqual(await mem.getSetting('folder-defaults:orchard'), {
      project: '~/Orchard',
      maxConcurrentWorkers: 5
    });
    await until(async () => calls.length === 3);
    const waiting = (await sidebar()).filter((r) => !r.child);
    assert.equal(waiting.length, 2);
    for (const run of waiting)
      assert.deepEqual(run.waitReason, { kind: 'concurrency_global', active: 3, limit: 3 });
    assert.equal(await globalLimit(), 3);
    await setLimit(5);
    assert.equal(await globalLimit(), 5);
    await until(async () => calls.length === 5);
    assert.ok((await sidebar()).every((r) => r.child && r.status === 'running' && !r.waitReason));
    await setLimit(3);
    await setLimit(2, 'orchard');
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
  assert.ok(idleBuilder);
  assert.ok(!paths.has(idleBuilder), 'the previous stage released its session after the receipt');
  assert.ok(
    builds.some((b) => paths.has(b.folder.slice('fixture/'.length))),
    'a live preview keeps its session'
  );
  assert.equal(
    (await mem.db.query("select id from chat_messages where text='Summary fixture'")).rows.length,
    5
  );
  const previews = await mem.db.query<{ urls: { url: string }[] }>(
    "select receipt->'previewUrls' as urls from workflow_tasks where run_id=$1 and stage_id='review'",
    [builds[0].run]
  );
  assert.deepEqual(previews.rows[0].urls, [
    { name: 'Ready', url: 'http://127.0.0.1:4602/fixture' }
  ]);
  const tree = { folder: builds[0].folder, common: 'fixture/.git' };
  assert.equal(await work.workflowUsesCheckout('another-owner', tree), true);
  assert.equal(
    await work.workflowUsesCheckout('another-owner', { ...tree, folder: 'unrelated' }),
    false
  );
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

test('managed passes reuse the verified checkout, target and chat or restore the original spec on a cold pass', async () => {
  for (const scenario of ['warm', 'switched'] as const) {
    cycle = scenario;
    passes.length = 0;
    try {
      await launchBatch(
        {
          folder: 'orchard',
          project: '~/Orchard',
          workflowId: 'builtin-ship',
          agents: agents.map((a) => ({ id: a.id, profile: a.target.profileId })),
          items: [{ title: 'Spacing ' + scenario, start: 1 }]
        },
        agents
      );
      await drain();
      await until(async () => queueIdle());
      assert.equal(passes.length, 4);
      const [build, review, fix, verify] = passes;
      assert.equal(build.chat === fix.chat, scenario === 'warm');
      assert.equal(review.chat, verify.chat);
      assert.match(build.prompt, /self-audit/);
      assert.match(review.prompt, /full audit/);
      assert.match(review.prompt, /Passed · Lint pass 1 \(reported by /);
      assert.match(verify.prompt, /Passed · Lint pass 2 \(reported by /);
      assert.doesNotMatch(review.prompt + verify.prompt, /Private fixture log/);
      assert.match(review.prompt, /pear.ts/);
      assert.match(fix.prompt, /^Rework pass 2/);
      assert.match(fix.prompt, /builtin-reviewer\/spacing/);
      assert.doesNotMatch(fix.prompt, /builtin-reviewer\/builtin-reviewer/);
      assert.equal(fix.prompt.includes('Original stage brief'), scenario === 'switched');
      assert.match(verify.prompt, /^Verification pass 2/);
      assert.match(verify.prompt, /Repaired spacing/);
      assert.match(verify.prompt, /fixed/);
      assert.match(verify.prompt, /\+ fix spacing/);
      assert.doesNotMatch(verify.prompt, /pear.ts|Original stage brief/);
      assert.deepEqual(verify.delta, ['hedge.ts']);
      const rows = await mem.db.query(
        "select distinct workspace->>'checkout' as pinned from workflow_tasks where child_chat_id=any($1::text[])",
        [passes.map((p) => p.chat)]
      );
      assert.deepEqual(rows.rows, [{ pinned: 'fixture/' + build.chat }]);
    } finally {
      cycle = undefined;
    }
  }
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

test('quota before checkout creates a child only after an approved resume', async () => {
  const { clearPlan, observePlan } = await import('../src/lib/server/ai/plan-usage.ts');
  const { recover } = await import('../src/lib/server/workflows/engine.ts');
  const { resume } = await import('../src/lib/server/workflows/runtime.ts');
  const agent = { cli: 'codex' as const };
  observePlan(agent).codex({
    rateLimits: {
      primary: { windowDurationMins: 10080, usedPercent: 100, resetsAt: Date.now() / 1000 + 3600 }
    }
  });
  const before = calls.length;
  const current = async () =>
    (
      await mem.db.query<{ id: string; version: number; status: string; child: string }>(
        "select r.id,r.version,r.status,t.child_chat_id as child from workflow_runs r join workflow_tasks t on t.run_id=r.id where r.title='Quota fixture' and t.stage_id='build'"
      )
    ).rows[0];
  try {
    await launchBatch(
      {
        folder: 'orchard',
        project: '~/Orchard',
        workflowId: 'builtin-ship',
        agents: agents.map((a) => ({ id: a.id, profile: a.target.profileId })),
        items: [{ title: 'Quota fixture', start: 1 }]
      },
      agents
    );
    await drain();
    await until(async () => queueIdle());
    const paused = await current();
    assert.equal(paused.status, 'paused_quota');
    assert.equal(paused.child, null);
    assert.equal(
      openings.some((o) => o.chat === paused.child),
      false
    );
    await recover(mem.db, []);
    clearPlan(agent);
    await drain();
    await until(async () => queueIdle());
    assert.equal(calls.length, before);
    assert.equal(await resume(paused.id, paused.version, ''), true);
    await drain();
    await until(async () => queueIdle());
    const resumed = await current();
    assert.ok(resumed.child);
    assert.deepEqual(
      openings.filter((o) => o.chat === resumed.child),
      [{ chat: resumed.child, mode: 'local' }]
    );
    assert.equal((await current()).status, 'waiting_gate');
  } finally {
    clearPlan(agent);
  }
});

test('changing providers at a quota pause binds a new chat to the pinned checkout', async () => {
  const { resume } = await import('../src/lib/server/workflows/runtime.ts');
  const {
    rows: [paused]
  } = await mem.db.query<{ id: string; task: string; child: string; version: number }>(`
   select r.id,r.version,t.id as task,t.child_chat_id as child from workflow_runs r join workflow_tasks t on t.run_id=r.id
   where r.title='Quota fixture' and t.stage_id='build'`);
  const tree = paths.get(paused.child)!.worktree;
  await mem.setSetting(defaults.treeKey(paused.child), tree);
  await mem.db.query(
    "update workflow_runs set status='paused_quota',current_stage_index=1 where id=$1",
    [paused.id]
  );
  await mem.db.query("update workflow_tasks set status='paused_quota' where id=$1", [paused.task]);
  assert.ok(
    await resume(paused.id, paused.version, 'Resume after quota', {
      task: paused.task,
      profile: 'b'
    })
  );
  const index = calls.length;
  await drain();
  await until(async () => queueIdle());
  const {
    rows: [resumed]
  } = await mem.db.query<{ child: string }>(
    'select child_chat_id as child from workflow_tasks where id=$1',
    [paused.task]
  );
  assert.ok(resumed.child);
  assert.notEqual(resumed.child, paused.child);
  assert.equal(calls[index].cli, 'claude');
  assert.equal(calls[index].folder, tree.folder);
  assert.equal(
    (await mem.getSetting<{ profile: string }>(models.chatChoiceKey(paused.child)))?.profile,
    'a'
  );
});

test('restart reopens the persisted checkout when no live session remains', async () => {
  const { recover } = await import('../src/lib/server/workflows/engine.ts');
  const { resume } = await import('../src/lib/server/workflows/runtime.ts');
  await launchBatch(
    {
      folder: 'orchard',
      project: '~/Orchard',
      workflowId: 'builtin-ship',
      agents: agents.map((a) => ({ id: a.id, profile: a.target.profileId })),
      items: [{ title: 'Restart fixture', start: 1 }]
    },
    agents
  );
  const child = crypto.randomUUID();
  const row = (
    await mem.db.query<{ id: string; parent_chat_id: string }>(
      "select id,parent_chat_id from workflow_runs where title='Restart fixture'"
    )
  ).rows[0];
  await mem.db.query(
    "insert into chats(id,title,folder_id,context) values($1,'Child','orchard',$2)",
    [child, 'handoff:' + row.parent_chat_id]
  );
  await mem.db.query(
    "update workflow_tasks set child_chat_id=$2,status='running' where run_id=$1",
    [row.id, child]
  );
  await mem.setSetting('chat-worktree:' + child, {
    source: '~/Orchard',
    folder: 'fixture/' + child,
    branch: 'test'
  });
  await recover(mem.db, []);
  const version = (
    await mem.db.query<{ version: number }>(
      "select version from workflow_runs where id=$1 and status='interrupted'",
      [row.id]
    )
  ).rows[0].version;
  assert.equal(paths.has(child), false);
  assert.equal(await resume(row.id, version, ''), true);
  await drain();
  await until(async () => queueIdle());
  assert.deepEqual(
    openings.filter((o) => o.chat === child),
    [{ chat: child, mode: 'resume' }]
  );
  assert.ok(calls.some((c) => c.run === row.id && c.folder === 'fixture/' + child));
});

test('missing profile and absent Developer Mode have separate safe reasons before checkout', async () => {
  const { starters } = await import('../src/lib/server/workflows/library.ts');
  const flow = starters().find((w) => w.slug === 'ship')!;
  const before = openings.length;
  for (const mode of ['ask', 'auto']) {
    const title = 'Missing permission ' + mode;
    missingProfile = mode === 'ask';
    try {
      await launchBatch(
        {
          folder: 'orchard',
          project: '~/Orchard',
          workflowId: flow.id,
          controls: flow.stages.map((s) => ({
            id: s.id,
            mode,
            interaction: s.interaction,
            gate: s.gate
          })),
          agents: agents.map((a) => ({ id: a.id, profile: a.target.profileId })),
          items: [{ title, start: 1 }]
        },
        agents
      );
      await drain();
      await until(async () => queueIdle());
      const task = (
        await mem.db.query<{
          status: string;
          mode: string;
          reason: string;
          child: string | null;
          id: string;
          version: number;
          children: number;
        }>(
          "select t.status,t.target->>'mode' as mode,t.receipt->>'summary' as reason,t.child_chat_id as child,r.id,r.version,(select count(*)::int from chats where context='handoff:'||r.parent_chat_id) as children from workflow_tasks t join workflow_runs r on r.id=t.run_id where t.title=$1",
          [title]
        )
      ).rows[0];
      assert.equal(task.status, 'interrupted');
      assert.equal(task.mode, mode);
      assert.match(task.reason, missingProfile ? /AI profile/ : /Developer Mode/);
      assert.doesNotMatch(task.reason, /fixture-private-detail/);
      assert.equal(openings.length, before);
      assert.equal(task.child, null);
      assert.equal(task.children, 0);
      if (mode === 'auto') {
        approved = true;
        const { resume } = await import('../src/lib/server/workflows/runtime.ts');
        assert.equal(await resume(task.id, task.version, ''), true);
        await drain();
        await until(async () => queueIdle());
        assert.ok(calls.some((c) => c.run === task.id && c.stage === 'build'));
      }
    } finally {
      approved = false;
      missingProfile = false;
    }
  }
});

test('ad hoc read-only workers share both limits, keep parent boundaries and recover without creating checkouts', async () => {
  const { track } = await import('../src/lib/server/workflows/store.ts');
  const { resume } = await import('../src/lib/server/workflows/runtime.ts');
  const { recover } = await import('../src/lib/server/workflows/engine.ts');
  const { trackRequest, recovered, providerHealth } =
    await import('../src/lib/server/ai/health.ts');
  const agent = { cli: 'codex' as const };
  const parentProfile = models.idOf(agent);
  const start = calls.length;
  const trees = openings.length;
  await mem.setSetting('access', { ...access, liveWrites: false });
  await mem.setSetting('maxConcurrentWorkers', 2);
  await mem.db.exec("insert into chat_folders(id,name) values('pear','Pear'),('apple','Apple')");
  await mem.setSetting('folder-defaults:pear', { maxConcurrentWorkers: 1 });
  async function add(folder: string | null) {
    const parent = crypto.randomUUID(),
      child = crypto.randomUUID();
    await mem.db.query(
      "insert into chats(id,title,folder_id,context) values ($1,'Parent',$3,null),($2,'Child',$3,$4)",
      [parent, child, folder, 'handoff:' + parent]
    );
    const choice = { profile: 'a' };
    for (const chat of [parent, child]) await mem.setSetting(models.chatChoiceKey(chat), choice);
    const ids = await track(mem.db, {
      parent,
      child,
      folder: folder ?? undefined,
      batch: crypto.randomUUID(),
      target: { cli: 'codex', profileId: 'a', mode: 'ask' },
      title: 'Test',
      brief: 'Review',
      isolated: false,
      handoff: { choice, parentProfile }
    });
    return { ...ids, parent, child };
  }
  const first = await add('pear'),
    second = await add('pear'),
    third = await add('apple'),
    loose = await add(null);
  // A fast fixture can enqueue multiple tickets within one clock tick.
  for (const [index, task] of [first, second, third, loose].entries())
    await mem.db.query('update workflow_tasks set created_at=$2 where run_id=$1', [
      task.runId,
      new Date(1700000000000 + index * 1000).toISOString()
    ]);
  const state = async (run: string) =>
    (
      await mem.db.query<{ status: string; version: number }>(
        'select status,version from workflow_runs where id=$1',
        [run]
      )
    ).rows[0];
  queue = Promise.withResolvers<void>();
  try {
    await drain();
    await until(async () => calls.length === start + 2);
    // Independent workers may reach the provider in either order.
    assert.deepEqual(
      new Set(calls.slice(start).map((c) => c.run)),
      new Set([first.runId, third.runId])
    );
    assert.equal(workers.get(first.child)?.run.parent_chat_id, first.parent);
    await mem.db.query('update chats set context=$2 where id=$1', [
      second.child,
      'handoff:' + first.parent
    ]);
    await recover(mem.db, [first.child, third.child]);
  } finally {
    queue.resolve();
  }
  await until(async () => queueIdle());
  assert.equal((await state(loose.runId)).status, 'interrupted');
  for (const task of [loose, second])
    assert.ok(await resume(task.runId, (await state(task.runId)).version, 'Continue'));
  trackRequest(agent)({ ok: false, why: 'limit' });
  try {
    await drain();
    await until(async () => queueIdle());
    assert.equal((await state(second.runId)).status, 'interrupted');
    assert.equal((await state(loose.runId)).status, 'paused_quota');
    assert.equal(calls.length, start + 2);
  } finally {
    recovered(agent, providerHealth(agent)!.id);
  }
  assert.ok(await resume(loose.runId, (await state(loose.runId)).version, 'Continue'));
  await drain();
  await until(async () => queueIdle());
  assert.equal((await state(loose.runId)).status, 'completed');
  assert.equal(calls.at(-1)?.run, loose.runId);
  assert.equal(openings.length, trees);

  // A provider-only worker can close its permission channel before say()
  // settles. Never translate a lost request into a completed receipt.
  const direct = await add(null);
  const permits = await import('../src/lib/server/ai/permits.ts');
  const { terminalReport } = await import('../src/lib/server/workflows/active.ts');
  let pending = false;
  let cancelled = false;
  onWorker = async (id) => {
    const worker = workers.get(id)!;
    worker.report = { outcome: 'completed', summary: 'Premature completion' };
    const call = permits.openPermitCall(
      { chat: id, scope: 'chat:' + id, where: 'A chat' },
      [],
      true
    );
    const review = permits.askLocal(
      call,
      { pages: true, title: 'Read this page?', detail: '' },
      {},
      new AbortController().signal
    );
    pending = !!worker.pendingInput?.() && !terminalReport(worker);
    permits.closePermitCall(call);
    cancelled = !(await review) && !terminalReport(worker);
  };
  try {
    await drain();
    await until(async () => queueIdle());
  } finally {
    onWorker = undefined;
  }
  assert.ok(pending && cancelled);
  assert.equal((await state(direct.runId)).status, 'needs_user');
  assert.ok(await resume(direct.runId, (await state(direct.runId)).version, 'Try again'));
  await drain();
  await until(async () => queueIdle());
  assert.equal((await state(direct.runId)).status, 'completed');
});

test('a reviewed wave plan waits for sign-off, resolves fresh bases, and isolates elected providers', async () => {
  const { POST, GET } = await import('../src/routes/api/agents/+server.ts');
  const { compile, starters } = await import('../src/lib/server/workflows/library.ts');
  const { initiatives, ticketLabel } = await import('../src/lib/chats/workflow-activity.ts');
  const read = async (query: string) =>
    (
      await GET({ url: new URL('http://localhost/api/agents?' + query) } as Parameters<
        typeof GET
      >[0])
    ).json();
  const post = (body: unknown) =>
    POST({
      request: new Request('http://localhost/api/agents', {
        method: 'POST',
        body: JSON.stringify(body)
      })
    } as Parameters<typeof POST>[0]);
  await mem.setSetting('access', access);
  await mem.setSetting('maxConcurrentWorkers', 3);
  await mem.db.exec(
    "insert into chat_folders(id,name) values('waves','Waves'); insert into chats(id,title,folder_id) values('plan','Feature','waves')"
  );
  await mem.setSetting('folder-defaults:waves', { project: '~/Orchard', maxConcurrentWorkers: 1 });
  const steps = compile(starters()[0].stages, agents).map((s) => ({ ...s, project: '~/Orchard' }));
  steps[0].gate = 'pause';
  await mem.db.query(
    "insert into workflow_runs(id,folder_id,parent_chat_id,title,status,stages) values('initiative','waves','plan','Orchard','waiting_alignment',$1)",
    [JSON.stringify(steps)]
  );
  await mem.db.exec(
    "insert into workflow_tasks(id,run_id,stage_id,title,brief,target,workspace,status) values('plan-task','initiative','pm','Orchard','Review','{}','{}','waiting_alignment')"
  );
  const plan = (await read('details=plan-task')).buildPlan;
  assert.equal(plan.limit, 1);
  const alternate = plan.options.find((o: { label: string }) => o.label.includes('Claude')).value;
  const input = {
    action: 'decide',
    decision: 'align',
    content: 'Approved requirements',
    id: 'initiative',
    version: 1,
    buildRevision: plan.revision,
    builds: [
      {
        id: 'shared',
        title: 'Contract',
        brief: 'x'.repeat(4000),
        scopePaths: ['packages/shared'],
        acceptanceCriteria: ['Schema passes']
      },
      { id: 'ui', title: 'Interface', brief: 'Build the table', wave: 2, agentId: alternate },
      { id: 'api', title: 'Backend', brief: 'Serve rows', wave: 2 }
    ]
  };
  await assert.rejects(post({ ...input, buildRevision: 'expired' }));
  await assert.rejects(
    post({ ...input, builds: [input.builds[0], { ...input.builds[1], agentId: 'not-here' }] })
  );
  const start = calls.length;
  let base = 'local';
  preferred = () => base;
  try {
    await post(input);
    await until(async () => queueIdle());
    assert.deepEqual(
      calls.slice(start).map((c) => c.stage),
      ['build', 'review', 'verify']
    );
    const cards = await read('folder=waves');
    assert.equal(cards.length, 3);
    const groups = initiatives(cards);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].title, 'Orchard');
    assert.match(groups[0].summary, /3 parallel branches/);
    const waiting = cards.filter((c: { wave: number }) => c.wave === 2);
    assert.equal(waiting.length, 2);
    for (const c of waiting) {
      assert.equal(ticketLabel(c), 'Queued (waiting for Wave 1)');
      assert.deepEqual(c.waitReason, { kind: 'wave', waitingWave: 1 });
    }
    const tasks = await mem.db.query<{ brief: string }>(
      "select brief from workflow_tasks where run_id='initiative' and stage_id<>'pm'"
    );
    for (const t of tasks.rows) {
      assert.match(t.brief, /packages\/shared/);
      assert.match(t.brief, /Schema passes/);
    }
    const batches = await mem.db.query<{ batch_id: string }>(
      "select distinct batch_id from workflow_runs where folder_id='waves'"
    );
    assert.equal(batches.rows.length, 1);
    assert.ok(batches.rows[0].batch_id);
    const foundation = cards.find((c: { wave: number }) => c.wave === 1);
    base = 'main';
    queue = Promise.withResolvers<void>();
    const before = openings.length;
    try {
      await post({
        action: 'decide',
        decision: 'advance',
        id: foundation.id,
        version: foundation.version,
        content: ''
      });
      await until(async () => calls.length === start + 4);
      assert.equal(openings.length, before + 1);
    } finally {
      queue.resolve();
    }
    await until(async () => queueIdle());
    assert.equal(openings.length, before + 2);
    assert.ok(openings.slice(before).every((o) => o.mode === 'main'));
    const builders = calls.slice(start + 3).filter((c) => c.stage === 'build');
    assert.deepEqual(new Set(builders.map((c) => c.cli)), new Set(['codex', 'claude']));
    assert.equal(new Set(builders.map((c) => c.folder)).size, 2);
  } finally {
    preferred = () => 'local';
  }
});

test('a reported build with a pending file cannot release the checkout or reach review', async () => {
  const { newSet, wait, discardSet, codeFor } = await import('../src/lib/server/live/changes.ts');
  const { resume } = await import('../src/lib/server/workflows/runtime.ts');
  let chat = '';
  let proposal: ReturnType<typeof newSet> | undefined;
  onWorker = async (id) => {
    const worker = workers.get(id)!;
    if (worker.task.stage_id !== 'build') return;
    chat = id;
    idleBuilder = id;
    const s = paths.get(id)!;
    await mem.setSetting(defaults.treeKey(id), s.worktree);
    proposal = newSet(id, 'session', s.folder, s.id);
    wait(proposal, {
      kind: 'create',
      path: s.folder + '/draft.ts',
      shown: 'draft.ts',
      root: s.folder,
      base: null,
      baseText: null,
      text: 'example'
    });
    worker.report = {
      outcome: 'blocked',
      summary: 'Waiting for approval',
      guidance: 'Approve draft.ts?',
      options: [{ label: 'Approve draft.ts' }]
    };
  };
  const start = calls.length;
  try {
    await launchBatch(
      {
        folder: 'orchard',
        project: '~/Orchard',
        workflowId: 'builtin-ship',
        agents: agents.map((a) => ({ id: a.id, profile: a.target.profileId })),
        items: [{ title: 'Unanswered file', start: 1 }]
      },
      agents
    );
    await drain();
    await until(async () => queueIdle());
  } finally {
    onWorker = undefined;
  }
  assert.ok(proposal);
  assert.ok(paths.has(chat));
  assert.ok(!calls.slice(start).some((c) => c.stage === 'review'));
  const task = (
    await mem.db.query<{ id: string; version: number; status: string; reason: string }>(
      "select t.run_id id,r.version,t.status,t.receipt->>'summary' reason from workflow_tasks t join workflow_runs r on r.id=t.run_id where child_chat_id=$1",
      [chat]
    )
  ).rows[0];
  assert.equal(task.status, 'waiting_user');
  assert.match(task.reason, /pending file changes/);
  assert.equal(await resume(task.id, task.version, 'Retry'), false);
  const saved = (
    await mem.db.query<{ receipt: { guidance: string; options?: unknown } }>(
      'select receipt from workflow_tasks where child_chat_id=$1',
      [chat]
    )
  ).rows[0].receipt;
  assert.match(saved.guidance, /verify the reviewed files/);
  assert.equal(saved.options, undefined);
  assert.ok(discardSet(proposal, codeFor(proposal)).ok);
  assert.ok(await resume(task.id, task.version, 'Continue without the draft'));
  await drain();
  await until(async () => queueIdle());
  assert.equal(calls.slice(start).filter((c) => c.stage === 'review').length, 1);
});

test('one brief, two independent checkouts, one review in the builder checkout and one parent result', async () => {
  const start = calls.length;
  const design = Promise.withResolvers<void>();
  const output: Record<string, string> = {
    pm: 'Shared brief',
    plan: 'Rapid click test',
    build: 'Disabled submit',
    review: 'One order confirmed'
  };
  const prompts = new Map<string, string>();
  const input = {
    folder: 'orchard',
    project: '~/Orchard',
    workflowId: 'builtin-parallel-fix',
    agents: agents.map((a) => ({ id: a.id, profile: a.target.profileId })),
    items: [{ title: 'Fix double orders', start: 0 }]
  };
  await assert.rejects(
    launchBatch({ ...input, items: [{ title: 'Skip ahead', start: 3 }] }, agents)
  );
  onWorker = async (id) => {
    const w = workers.get(id)!;
    const stage = w.task.stage_id;
    prompts.set(stage, w.assignment!);
    await mem.setSetting(defaults.treeKey(id), paths.get(id)!.worktree);
    w.report = { outcome: 'completed', summary: output[stage] };
    if (stage === 'plan') await design.promise;
  };
  try {
    const batch = await launchBatch(input, agents);
    await drain();
    await until(async () => prompts.size === 3);
    const run = calls[start].run;
    const tasks = async () =>
      (
        await mem.db.query<{ stage_id: string; status: string }>(
          'select stage_id,status from workflow_tasks where run_id=$1',
          [run]
        )
      ).rows;
    await until(async () =>
      (await tasks()).some((t) => t.stage_id === 'build' && t.status === 'completed')
    );
    assert.equal((await tasks()).length, 3);
    assert.match(prompts.get('pm')!, /You are Mira.*Your step: 1\. Write the brief/);
    assert.match(prompts.get('pm')!, /Project objective \(background only\): Fix double orders/);
    assert.match(prompts.get('plan')!, /You are Leo.*2a\./);
    assert.match(prompts.get('build')!, /You are New builder.*2b\./);
    assert.match(prompts.get('plan')!, /Shared brief/);
    assert.match(prompts.get('build')!, /Shared brief/);
    assert.doesNotMatch(prompts.get('plan')!, /Disabled submit/);
    assert.equal(new Set(calls.slice(start).map((c) => c.folder)).size, 3);
    design.resolve();
    await Promise.all([drain(), drain()]);
    await until(async () => queueIdle());
    const turns = calls.slice(start);
    assert.equal(turns.length, 4);
    assert.equal(turns[3].folder, turns.find((c) => c.stage === 'build')!.folder);
    assert.match(
      prompts.get('review')!,
      /Leo.*Rapid click test.*Implement the fix.*Disabled submit/s
    );
    const messages = await mem.db.query<{ text: string }>(
      `select text from chat_messages m join workflow_runs r on m.chat_id=r.parent_chat_id where r.batch_id=$1 and m.trail ? 'runs'`,
      [batch]
    );
    assert.deepEqual(
      messages.rows.map((m) => m.text),
      ['Review the fix\n\nOne order confirmed']
    );
  } finally {
    design.resolve();
    onWorker = undefined;
  }
});

test('saved dependencies survive reload, blocked workers retry alone and approval releases the join once', async () => {
  const { POST, GET } = await import('../src/routes/api/agents/+server.ts');
  const { starters } = await import('../src/lib/server/workflows/library.ts');
  const { decide, locked, settle } = await import('../src/lib/server/workflows/engine.ts');
  const { resume } = await import('../src/lib/server/workflows/runtime.ts');
  const { receipt } = await import('../src/lib/server/workflows/receipt.ts');
  const flow = starters().find((f) => f.slug === 'parallel-fix')!;
  const stages = structuredClone(flow.stages);
  stages[1].gate = 'pause';
  const save = {
    action: 'save',
    folder: 'orchard',
    name: 'Review orchard',
    slug: 'orchard-review',
    stages
  };
  const post = (body: unknown) =>
    POST({
      request: new Request('http://localhost/api/agents', {
        method: 'POST',
        body: JSON.stringify(body)
      })
    } as Parameters<typeof POST>[0]);
  for (const dependsOn of [['build'], ['pm', 'pm'], ['missing'], ['plan'], [], undefined]) {
    await assert.rejects(
      post({ ...save, stages: stages.map((s, i) => (i === 1 ? { ...s, dependsOn } : s)) })
    );
  }
  await assert.rejects(
    post({
      ...save,
      stages: stages.map((s, i) =>
        i === 1 || i === 2 ? { ...s, workspace: { mode: 'shared_worktree', fromStageId: 'pm' } } : s
      )
    })
  );
  await post(save);
  const library = await (
    await GET({ url: new URL('http://localhost/api/agents?library&folder=orchard') } as Parameters<
      typeof GET
    >[0])
  ).json();
  const saved = library.workflows.find((s: { slug: string }) => s.slug === save.slug);
  assert.deepEqual(saved.stages, stages);
  const start = calls.length;
  let previous: import('../src/lib/server/workflows/engine.ts').Task | undefined;
  onWorker = async (id) => {
    const w = workers.get(id)!;
    await mem.setSetting(defaults.treeKey(id), paths.get(id)!.worktree);
    if (w.task.stage_id === 'build') {
      if (!previous) {
        previous = w.task;
        w.report = { summary: 'First try', checks: [{ name: 'example', passed: false }] };
      } else {
        assert.equal(await settle(mem.db, previous, receipt('late reply'), 'completed'), false);
        w.report = { summary: 'Corrected', outcome: 'completed' };
      }
    }
  };
  try {
    await launchBatch(
      {
        folder: 'orchard',
        project: '~/Orchard',
        workflowId: saved.id,
        agents: agents.map((a) => ({ id: a.id, profile: a.target.profileId })),
        items: [{ title: 'Retry check', start: 0 }]
      },
      agents
    );
    await drain();
    await until(async () => queueIdle());
    const id = calls[start].run;
    const blocked = (await locked(mem.db, id))!;
    assert.equal(blocked.status, 'needs_user');
    assert.equal(await decide(mem.db, id, blocked.version, 'advance', ''), false);
    assert.equal(await resume(id, blocked.version, 'Fix the check'), true);
    assert.equal(await resume(id, blocked.version, 'Again'), false);
    await drain();
    await until(async () => queueIdle());
    const gate = (await locked(mem.db, id))!;
    assert.equal(gate.status, 'waiting_gate');
    assert.equal(gate.current_stage_index, 1);
    assert.equal(calls.length, start + 4);
    assert.deepEqual(
      await Promise.all([
        decide(mem.db, id, gate.version, 'advance', ''),
        decide(mem.db, id, gate.version, 'advance', '')
      ]),
      [true, false]
    );
    await drain();
    await until(async () => queueIdle());
    const turns = calls.slice(start);
    assert.deepEqual(turns.map((c) => c.stage).sort(), ['build', 'build', 'plan', 'pm', 'review']);
    assert.equal((await locked(mem.db, id))!.status, 'completed');
    const detail = await mem.db.query<{ brief: string }>(
      "select brief from workflow_tasks where run_id=$1 and stage_id='review'",
      [id]
    );
    assert.match(detail.rows[0].brief, /Corrected/);
    assert.doesNotMatch(detail.rows[0].brief, /First try/);
  } finally {
    onWorker = undefined;
  }
});

test('recovery never replays a branch and cancellation rejects a late result', async () => {
  const { recover, locked, settle } = await import('../src/lib/server/workflows/engine.ts');
  const { resume, cancelRun } = await import('../src/lib/server/workflows/runtime.ts');
  const { receipt } = await import('../src/lib/server/workflows/receipt.ts');
  const batch = await launchBatch(
    {
      folder: 'orchard',
      project: '~/Orchard',
      workflowId: 'builtin-parallel-fix',
      agents: agents.map((a) => ({ id: a.id, profile: a.target.profileId })),
      items: [{ title: 'Stop check', start: 0 }]
    },
    agents
  );
  const id = (
    await mem.db.query<{ id: string }>('select id from workflow_runs where batch_id=$1', [batch])
  ).rows[0].id;
  const claim = async (stage: string) =>
    (
      await mem.db.query<import('../src/lib/server/workflows/engine.ts').Task>(
        "update workflow_tasks set status='running' where run_id=$1 and stage_id=$2 and status='queued' returning *",
        [id, stage]
      )
    ).rows[0];
  await settle(mem.db, await claim('pm'), receipt('Brief'), 'completed');
  await settle(mem.db, await claim('plan'), receipt('Design'), 'completed');
  const task = await claim('build');
  await recover(mem.db, []);
  const stopped = (await locked(mem.db, id))!;
  assert.equal(stopped.status, 'interrupted');
  assert.equal(stopped.current_stage_index, 2);
  assert.equal(await resume(id, stopped.version, 'Finish the fix'), true);
  assert.equal((await claim('build')).id, task.id);
  assert.equal(await cancelRun(id, (await locked(mem.db, id))!.version), true);
  assert.equal(await settle(mem.db, task, receipt('Late result'), 'completed'), false);
  const rows = await mem.db.query<{ stage_id: string; status: string }>(
    'select stage_id,status from workflow_tasks where run_id=$1 order by stage_id',
    [id]
  );
  assert.deepEqual(
    rows.rows.map((t) => [t.stage_id, t.status]),
    [
      ['build', 'cancelled'],
      ['plan', 'completed'],
      ['pm', 'completed']
    ]
  );
});
