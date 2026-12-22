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

test('usage keeps identical names in different workflows separate', () => {
  const usage = byWorkflow(
    ['one', 'two'].map((workflow_id) => ({
      workflow_id,
      run: workflow_id,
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
