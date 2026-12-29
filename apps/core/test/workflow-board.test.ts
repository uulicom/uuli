import { useTeamGitFixture, recordPresets, scopeFor, projectFixture } from './preset-fixture.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
useThrowawayHome('workflow-board', { scan: true, closeMemory: true });
await useTeamGitFixture();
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
  projectFixture('Orchard');
  const starts = await recordPresets();
  const input = {
    envelope: scopeFor('~/Orchard', 'model-a', 'model-b'),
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
  assert.equal(starts.length, 5);
  assert.equal((await mem.db.query('select id from workflow_tasks')).rows.length, 0);
  const presets = (
    await mem.db.query<{
      id: string;
      parent: string;
      step: import('#lib/server/workflows/store-types.ts').Step;
      playbook: string;
    }>(
      "select r.id,r.parent_chat_id as parent,r.stages->0 as step,payload->>'playbook' as playbook from workflow_runs r join workflow_events e on e.run_id=r.id and e.kind='preset'"
    )
  ).rows;
  assert.equal(new Set(presets.map((p) => p.parent)).size, 5);
  assert.equal(presets.filter((p) => p.step.name === 'Build').length, 2);
  const preset = presets.find((p) => p.step.name === 'Build')!;
  assert.match(preset.step.workers[0].instructions, /Use pears/);
  assert.doesNotMatch(compile(flow.stages, agents)[1].workers[0].instructions, /Use pears/);
  assert.match(preset.playbook, /Tree [13]/);
  // Supply the worker the parent would start so the board and usage reports
  // can be checked independently of provider responses.
  const task = { id: 'fruit-builder', run_id: preset.id };
  await mem.db.query(
    "insert into workflow_tasks(id,run_id,stage_id,agent_id,title,brief,workspace,target,status,started_at) values ($1,$2,'build','builtin-builder','Build','Use pears','{}','{}','running',now())",
    [task.id, task.run_id]
  );
  const cards = await board('folder=orchard');
  assert.equal(
    cards.find((c: { parent: string }) => c.parent === preset.parent)?.folderName,
    undefined
  );
  assert.equal((await board())[0].folderName, 'Orchard');
  assert.deepEqual(await board('folder=elsewhere'), []);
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
  const child = crypto.randomUUID();
  await mem.db.query(
    "insert into chats(id,title,context,folder_id) values($1,'Build',$2,'orchard')",
    [child, 'handoff:' + preset.parent]
  );
  await mem.db.query(
    "update workflow_tasks set status='completed',child_chat_id=$3,receipt=$1 where id=$2",
    [
      JSON.stringify({ summary: 'Ready to review', changedFiles: [{ path: 'fruit.ts' }] }),
      task.id,
      child
    ]
  );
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
  await mem.db.query('update chats set title_private=true where id=$1', [preset.parent]);
  assert.equal((await board('parent=' + preset.parent))[0].title, 'Private chat');
  await assert.rejects(board('details=' + task.id));
  await assert.rejects(launchBatch({ ...input, items: [other] }, agents));
  await launchBatch({ ...input, items: [{ ...other, base: undefined }] }, agents);
  const override = await mem.db.query<{ agent: string }>(
    "select stages->0->'workers'->0->>'id' as agent from workflow_runs where title='Override'"
  );
  assert.equal(override.rows[0].agent, other.agentId);
});
