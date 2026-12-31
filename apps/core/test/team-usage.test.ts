import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
import { liveUsage, trackUsage } from '#lib/server/ai/live-usage.ts';
import { runTotals, teamUsage } from '#lib/chats/token-mix.ts';
import { teamRows } from '#lib/chats/team-feed.ts';
import type { Details, Ticket } from '#lib/chats/workflow-activity.ts';

useThrowawayHome('team-usage', { scan: true });

const step = {
  task: 'one',
  stage: 'build',
  agent: 'agent',
  attempt: 1,
  started: new Date(1000).toISOString(),
  status: 'running',
  tokens: 0,
  ms: 0
};

test('Team rows tick from worker start, freeze on finish and omit queued time', () => {
  const details = { stages: [{ id: 'build' }], steps: [step] } as unknown as Details;
  const ticket = { idx: 0, runstate: 'running' } as Ticket;
  const row = (now: number) => teamRows(details, ticket, new Set(), [], now)[0];
  assert.equal(row(4000).usage?.ms, 3000);
  assert.equal(row(6000).usage?.ms, 5000);
  assert.equal(row(6000).usage?.label, 'Pending');
  details.steps = [{ ...step, status: 'queued' }];
  assert.equal(row(6000).usage, undefined);
  details.steps = [{ ...step, status: 'completed', finished: new Date(3000).toISOString() }];
  assert.equal(row(8000).usage?.ms, 2000);
});

test('ACP context updates replace occupancy and never count as consumption', () => {
  const call = trackUsage('acp');
  try {
    for (const used of [400, 250, -1, Infinity, 3.5, 9000])
      call.context({ type: 'context.window', used, limit: 800 });
    const live = { ...step, liveUsage: liveUsage(['acp']) };
    assert.equal(teamUsage([live], 3000).context, '250 / 800 context');
    assert.equal(teamUsage([live], 3000).label, 'Pending');
    assert.equal(runTotals([live]).tokens, 0);
    call.context({ type: 'context.compacted' });
    assert.equal(liveUsage(['acp']), undefined);
  } finally {
    call.close();
  }
});

test('Antigravity step updates are keyed, then replaced by each prompt result', async () => {
  const { agyStreamAdapter } = await import('#lib/server/ai/antigravity.ts');
  const { tokenCounts } = await import('#lib/server/ai/call-log.ts');
  const call = trackUsage('agy');
  const stream = agyStreamAdapter(
    (event) => {
      if (event.type === 'result') call.result(tokenCounts(event.usage, 'agy').tokens);
    },
    { onStepUsage: (id, usage) => call.report(tokenCounts(usage, 'agy').tokens, id) }
  );
  const update = (step_index: number, input_tokens: number) =>
    stream(
      JSON.stringify({
        event: 'step_update',
        step_update: { step_index, step_type: 'agent_response', usage: { input_tokens } }
      })
    );
  const result = (total_tokens: number) =>
    stream(JSON.stringify({ event: 'result', result: { usage: { total_tokens } } }));
  try {
    update(-1, 900);
    update(1, 50);
    update(1, 60);
    update(2, 20);
    assert.equal(liveUsage(['agy'])?.tokens, 80);
    result(75);
    update(1, 10);
    assert.equal(liveUsage(['agy'])?.tokens, 85);
    result(11);
    assert.equal(liveUsage(['agy'])?.tokens, 86);
  } finally {
    call.close();
  }
  assert.equal(liveUsage(['agy']), undefined);
});

test('only open calls supplement recorded tokens, including across retries', () => {
  const a = trackUsage('a');
  const b = trackUsage('b');
  try {
    a.report(20);
    a.report(35);
    a.report(-1);
    b.report(7);
    b.report(8);
    assert.equal(liveUsage(['a'])?.tokens, 35);
    assert.equal(liveUsage(['a', 'b', 'a'])?.tokens, 43);
    const live = { ...step, tokens: 10, liveUsage: liveUsage(['a', 'b']) };
    assert.equal(teamUsage([live], 4000).label, '~53 tokens');
    assert.equal(runTotals([live]).tokens, 10);
    const partial = { ...step, tokens: 40, liveUsage: liveUsage(['b']) };
    assert.equal(teamUsage([partial], 5000).tokens, 48);
    const final = { ...live, status: 'completed', tokens: 47 };
    assert.equal(teamUsage([final], 6000).label, '47 tokens');
    assert.equal(teamUsage([final], 6000).context, undefined);
  } finally {
    a.close();
    b.close();
  }
});

test('the board replaces a live sample with the ledger result even before tracker cleanup', async () => {
  const { memory } = await import('@uuli/memory');
  const { GET } = await import('../src/routes/api/agents/+server.ts');
  const mem = await memory();
  await mem.db.exec(`insert into chats(id,title) values('parent','Garden');
    insert into chats(id,title,context) values('worker','Build','handoff:parent');
    insert into workflow_runs(id,parent_chat_id,title,status,stages)
      values('run','parent','Garden','running','[{"id":"build","name":"Build","role":"build","workspace":{}}]');
    insert into workflow_tasks(id,run_id,stage_id,child_chat_id,stage_attempt,agent_id,title,brief,target,workspace,status)
      values('one','run','build','worker',1,'builtin-builder','Build','Build','{}','{}','running')`);
  const id = await mem.startEgress({
    purpose: 'chat',
    to: 'claude',
    profile: null,
    model: 'sample',
    pieces: null,
    withheld: [],
    bytes: 10,
    tools: false,
    runId: 'run',
    chatId: 'worker',
    taskId: 'one'
  });
  const sample = trackUsage(id);
  const read = async () => {
    const url = new URL('http://localhost/api/agents?details=one');
    const details: Details = await (await GET({ url } as Parameters<typeof GET>[0])).json();
    assert.ok(!JSON.stringify(details).includes(id));
    return details.steps;
  };
  try {
    assert.equal(teamUsage(await read(), Date.now()).label, 'Pending');
    sample.context({ type: 'context.window', used: 200, limit: 900 });
    sample.report(25, 'first');
    sample.report(30, 'first');
    sample.report(10, 'second');
    const steps = await read();
    assert.equal(runTotals(steps).tokens, 0);
    assert.equal(teamUsage(steps, Date.now()).label, '~40 tokens');
    assert.equal(teamUsage(steps, Date.now()).context, '200 / 900 context');
    await mem.finishEgress(id, { ok: true, tokens: 42, ms: 300 });
    const settled = await read();
    assert.equal(settled[0].liveUsage, undefined);
    assert.equal(teamUsage(settled, Date.now()).label, '42 tokens');
    assert.equal(runTotals(settled).tokens, 42);
  } finally {
    sample.close();
  }
});

test('Codex counts only fields with a known baseline on a resumed thread', async () => {
  const { codexTurnUsage } = await import('#lib/server/ai/codex-app.ts');
  const { tokenCounts } = await import('#lib/server/ai/call-log.ts');
  const totals = { totalTokens: 150, inputTokens: 135, outputTokens: 15 };
  const count = (prior?: Record<string, number>, resumed = true) =>
    tokenCounts(codexTurnUsage(totals, prior, resumed), 'codex').tokens;
  assert.equal(count(undefined, false), 150);
  assert.equal(count(), null);
  assert.equal(count({ totalTokens: 120 }), 30);
  assert.equal(count({ totalTokens: 200 }), null);
  assert.equal(count({ inputTokens: 125, outputTokens: 10 }), 15);
});

test('missing results stay distinct from reported zero and queue time is excluded', () => {
  const done = { ...step, status: 'completed', hasUsage: false };
  assert.equal(teamUsage([done], 5000).label, 'Not reported');
  assert.equal(teamUsage([{ ...done, hasUsage: true }], 5000).label, '0 tokens');
  const queued = { ...step, status: 'queued', ms: 400 };
  assert.equal(teamUsage([step, queued], 5000).ms, 4000);
  assert.equal(teamUsage([step], 500).ms, 0);
});
