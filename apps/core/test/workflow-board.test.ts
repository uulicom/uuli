import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
useThrowawayHome('workflow-board', { scan: true, closeMemory: true });
const { memory } = await import('@uuli/memory');
const { starterAgents } = await import('../src/lib/server/workflows/builtins.ts');
const { launchBatch, compile, starters } = await import('../src/lib/server/workflows/library.ts');
const { GET } = await import('../src/routes/api/agents/+server.ts');
const { tokenReport, byWorkflow } = await import('../src/lib/server/ai/usage.ts');
const { tokenCounts } = await import('../src/lib/server/ai/call-log.ts');
const agents = starterAgents(
  [
    { cli: 'codex', profileId: 'model-a', mode: 'plan' },
    { cli: 'claude', profileId: 'model-b', mode: 'plan' }
  ],
  '2026-01-01'
);
const board = async (query = '') => {
  const url = new URL('http://localhost/api/agents?' + query);
  return (await GET({ url } as Parameters<typeof GET>[0])).json();
};

test('workflow totals include orchestration but task averages only include workers', () => {
  const [group] = byWorkflow([
    { run: 'one', task: 'item', tokens: 120 },
    { run: 'one', task: null, tokens: 15 }
  ] as Parameters<typeof byWorkflow>[0])['By Workflow'];
  assert.equal(group.tokens, 135);
  assert.equal(group.taskTokens, 120);
  assert.equal(group.tasks, 1);
});

test('usage keeps identical names in different workflows separate', () => {
  const usage = byWorkflow(
    ['one', 'two'].map((workflow_id) => ({
      workflow_id,
      run: workflow_id,
      folder_id: workflow_id,
      folder: 'Garden',
      workflow: 'Ship',
      stage: 'Build',
      agent: 'Reviewer',
      agent_id: workflow_id,
      task: 'task',
      tokens: 11,
      attempt: 1
    })) as Parameters<typeof byWorkflow>[0]
  );
  for (const groups of Object.values(usage)) {
    assert.equal(groups.length, 2);
    assert.equal(new Set(groups.map((g) => g.key)).size, 2);
    assert.deepEqual(
      groups.map((g) => g.tokens),
      [11, 11]
    );
  }
});

test('five independent starts, folder notes, private titles and exact workflow usage', async () => {
  const mem = await memory();
  await mem.setSetting('access', {
    agent: { cli: 'codex' },
    liveReads: true,
    liveWrites: true,
    aiReadsText: true,
    folders: [],
    sources: {}
  });
  await mem.db.exec("insert into chat_folders(id,name) values('orchard','Orchard')");
  await mem.setSetting('folder-defaults:orchard', {
    project: '~/Orchard',
    agentNotes: { 'builtin-builder': 'Use pears' }
  });
  const flow = starters()[0];
  const input = {
    folder: 'orchard',
    workflowId: flow.id,
    project: '~/Orchard',
    agents: agents.map((a) => ({ id: a.id, profile: a.target.profileId })),
    items: Array.from({ length: 5 }, (_, i) => ({ title: 'Tree ' + i, start: i % 2 }))
  };
  await assert.rejects(launchBatch({ ...input, project: '~/Other' }, agents));
  await assert.rejects(launchBatch({ ...input, agents: [] }, agents));
  await assert.rejects(launchBatch({ ...input, revision: 'stale' }, agents));
  const other = {
    title: 'Override',
    start: 0,
    agentId: 'builtin-architect',
    base: 'topic@' + 'a'.repeat(40)
  };
  await assert.rejects(
    launchBatch(
      { ...input, items: [other], agents: input.agents.filter((a) => a.id !== other.agentId) },
      agents
    )
  );
  await launchBatch(input, agents);
  const cards = await board('folder=orchard');
  assert.equal(cards.length, 5);
  assert.equal(cards[0].folderName, undefined);
  assert.equal((await board())[0].folderName, 'Orchard');
  assert.equal(new Set(cards.map((c: { parent: string }) => c.parent)).size, 5);
  assert.equal(cards.filter((c: { stage: string }) => c.stage === 'Build').length, 2);
  assert.deepEqual(await board('folder=elsewhere'), []);
  const task = (
    await mem.db.query<{ brief: string; run_id: string; id: string }>(
      "select * from workflow_tasks where stage_id='build'"
    )
  ).rows[0];
  assert.match(task.brief, /Use pears/);
  assert.doesNotMatch(compile(flow.stages, agents)[1].workers[0].instructions, /Use pears/);
  const counts = tokenCounts(
    { input_tokens: 12, cached_input_tokens: 6, output_tokens: 3 },
    'codex',
    true
  );
  for (const attempt of [1, 2, 0]) {
    const id = await mem.startEgress({
      purpose: 'chat',
      to: 'codex',
      profile: null,
      model: 'sample',
      pieces: null,
      withheld: [],
      bytes: 10,
      tools: false,
      runId: task.run_id,
      workflowId: flow.id,
      ...(attempt
        ? { stageId: 'build', stageAttempt: attempt, agentId: 'builtin-builder', taskId: task.id }
        : {})
    });
    await mem.finishEgress(id, { ok: true, ...counts, ms: 7 });
  }
  const usage = (await tokenReport('24h', new Date(Date.now() + 1000))).workflowUsage;
  assert.equal(usage['By Folder'][0].name, 'Orchard');
  assert.equal(usage['By Workflow'][0].tokens, 45);
  assert.equal(usage['By Workflow'][0].rework, 15);
  assert.equal(usage['By Workflow'][0].cacheRead, 18);
  for (const rows of Object.values(usage))
    assert.equal(
      rows.reduce((n, r) => n + r.tokens, 0),
      45
    );
  await mem.db.query('update workflow_tasks set receipt=$1 where id=$2', [
    JSON.stringify({ summary: 'Ready to review', changedFiles: [{ path: 'fruit.ts' }] }),
    task.id
  ]);
  const details = await board('details=' + task.id);
  assert.equal(details.steps[0].task, task.id);
  assert.equal(details.steps[0].summary, 'Ready to review');
  assert.equal(details.steps[0].specialist, 'Byte');
  assert.equal(details.steps[0].files, 1);
  assert.ok(details.steps[0].started);
  assert.ok(!JSON.stringify(details.steps).includes('Use pears'));
  assert.equal(details.steps[0].tokens, 30);
  assert.equal(details.steps[1].stage, 'Orchestrator');
  assert.equal(
    details.steps.reduce((n: number, s: { tokens: number }) => n + s.tokens, 0),
    45
  );
  await mem.db.query('update chats set title_private=true where id=$1', [cards[0].parent]);
  assert.equal((await board('parent=' + cards[0].parent))[0].title, 'Private chat');
  await assert.rejects(board('details=' + cards[0].task));
  await launchBatch({ ...input, items: [other] }, agents);
  const override = await mem.db.query<{ agent_id: string; workspace: { targetRef: string } }>(
    "select agent_id, workspace from workflow_tasks where title='Override'"
  );
  assert.equal(override.rows[0].agent_id, other.agentId);
  assert.equal(override.rows[0].workspace.targetRef, other.base);
  const { releaseQuota } = await import('../src/lib/server/workflows/runtime.ts');
  await mem.db.exec(`update workflow_runs set status='paused_quota' where title='Override';
  update workflow_tasks set status='paused_quota', escalation='{"reset":500}' where title='Override'`);
  assert.equal(await releaseQuota(mem.db, 499), 500);
  const status = async () =>
    (
      await mem.db.query<{ status: string }>(
        "select status from workflow_tasks where title='Override'"
      )
    ).rows[0].status;
  assert.equal(await status(), 'paused_quota');
  await Promise.all([releaseQuota(mem.db, 500), releaseQuota(mem.db, 501)]);
  assert.equal(await status(), 'queued');
  assert.equal(
    (await mem.db.query("select status from workflow_runs where title='Override'")).rows[0].status,
    'running'
  );
  await mem.db.exec(
    "update workflow_runs set status='needs_user' where title='Override';update workflow_tasks set status='waiting_user' where title='Override'"
  );
  await releaseQuota(mem.db, 1000);
  assert.equal(await status(), 'waiting_user');
});

test('manual rework uses only the latest blockers and checks their exact IDs on the new build', async () => {
  const { db } = await memory();
  const { enqueue, locked, settle, handoffPreview, event } =
    await import('#lib/server/workflows/engine.ts');
  const { receipt } = await import('#lib/server/workflows/receipt.ts');
  const { requestChanges } = await import('#lib/server/workflows/runtime.ts');
  const [, build, review] = starters()[0].stages;
  const stages = compile(
    [
      build,
      {
        ...review,
        gate: 'pause',
        loop: undefined,
        agentIds: ['builtin-reviewer', 'builtin-architect'],
        parallelism: 'fan_out'
      }
    ],
    agents
  );
  await db.exec("insert into chats(id,title) values ('parent','Garden')");
  await db.query(
    "insert into workflow_runs(id,parent_chat_id,title,status,stages) values('manual','parent','Garden','draft',$1)",
    [JSON.stringify(stages)]
  );
  const run = async () => (await locked(db, 'manual'))!;
  const take = async () =>
    (
      await db.query<import('#lib/server/workflows/engine.ts').Task>(
        "update workflow_tasks set status='running' where run_id='manual' and status='queued' returning *"
      )
    ).rows;
  const checklist = async (task: string) =>
    (
      await db.query<{ payload: { required: string[] } }>(
        "select payload from workflow_events where run_id='manual' and task_id=$1 and kind='rework_checklist'",
        [task]
      )
    ).rows.map((row) => row.payload.required);
  await db.transaction(async (tx) => enqueue(tx, (await locked(tx, 'manual'))!, 0));
  await settle(db, (await take())[0], receipt('Built'), 'completed');
  const blocker = {
    id: 'A',
    summary: 'Missing check',
    severity: 'blocking' as const,
    raisedBy: []
  };
  const single = { ...blocker, id: 'B', file: 'plants.ts', line: 42, summary: 'Missing label' };
  const suggestion = {
    ...blocker,
    id: 'C',
    severity: 'suggestion' as const,
    summary: 'Optional copy'
  };
  const [one, two] = (await take()).sort((a, b) => (a.id < b.id ? -1 : 1));
  await settle(db, one, receipt('Review', { findings: [blocker, suggestion] }), 'completed');
  await settle(db, two, receipt('Review', { findings: [blocker, single] }), 'completed');
  const paused = await run();
  assert.equal(paused.status, 'needs_user');
  await event(db, 'manual', 'review', { stage: 'another-review', single: [suggestion] });
  assert.equal(await requestChanges('manual', paused.version - 1, 'Stale'), false);
  assert.equal(await requestChanges('manual', paused.version, ''), true);
  assert.equal(await requestChanges('manual', paused.version, ''), false);
  const [retry] = await take();
  const required = [one.agent_id + '/A', two.agent_id + '/B'];
  assert.equal(retry.stage_id, 'build');
  assert.equal(retry.agent_id, 'builtin-builder');
  const { pass, ...workspace } = retry.workspace;
  assert.deepEqual(
    pass?.blockers.map((f) => f.id),
    required
  );
  assert.deepEqual(workspace, { mode: 'shared_worktree', fromStageId: 'build' });
  assert.match(retry.brief, /Missing check/);
  assert.match(retry.brief, /Missing label/);
  assert.match(retry.brief, /plants\.ts/);
  assert.doesNotMatch(retry.brief, /Optional copy/);
  for (const id of required) assert.ok(retry.brief.includes(id));
  assert.deepEqual(await checklist(retry.id), [required]);
  assert.match(
    await handoffPreview(db, await run(), retry, receipt('Done')),
    /Awaiting resolution/
  );
  const fixed = required.map((id) => ({
    ...blocker,
    id,
    resolution: { status: 'fixed' as const }
  }));
  await settle(db, retry, receipt('Done', { findings: fixed }), 'completed');
  const [next, peer] = await take();
  await settle(
    db,
    next,
    receipt('Review', { findings: [{ ...blocker, id: 'D', summary: 'Broken link' }] }),
    'completed'
  );
  await settle(db, peer, receipt('Review'), 'completed');
  assert.equal(await requestChanges('manual', (await run()).version, 'Check on mobile'), true);
  const [last] = await take();
  assert.match(last.brief, /Broken link/);
  assert.match(last.brief, /Check on mobile/);
  assert.doesNotMatch(last.brief, /Missing check|Missing label|Optional copy/);
  assert.deepEqual(await checklist(last.id), [[next.agent_id + '/D']]);
  await settle(db, last, receipt('Done'), 'completed');
  assert.equal((await run()).status, 'needs_user');
  assert.equal(await requestChanges('manual', (await run()).version, '  '), false);
  assert.equal(await requestChanges('manual', (await run()).version, 'Try a smaller fix'), true);
  const [manual] = await take();
  assert.match(manual.brief, /Try a smaller fix/);
  assert.doesNotMatch(manual.brief, /Broken link/);
  assert.deepEqual(await checklist(manual.id), []);
  await settle(db, manual, receipt('Done'), 'completed');
  const clean = await take();
  for (const reviewer of clean) await settle(db, reviewer, receipt('No blockers'), 'completed');
  const gate = await run();
  assert.equal(gate.status, 'waiting_gate');
  assert.equal(await requestChanges('manual', gate.version, ''), false);
  // A paused review from a previous version may have no attempt number.
  const setReview = async (attempt?: number) =>
    db.query(
      `update workflow_events set payload=$1 where id=(
         select id from workflow_events where run_id='manual' and kind='review'
         order by created_at desc,id desc limit 1)`,
      [JSON.stringify({ stage: review.id, attempt, single: [single] })]
    );
  await setReview(1);
  assert.equal(await requestChanges('manual', gate.version, ''), false);
  await setReview();
  assert.equal(await requestChanges('manual', gate.version, ''), true);
  assert.deepEqual(await checklist((await take())[0].id), [[single.id]]);
});
