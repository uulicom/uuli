import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import type { Step, Run, Task } from '#lib/server/workflows/engine.ts';
import { useThrowawayHome } from './home.ts';
useThrowawayHome('adaptive-team', { scan: true });
const { memory } = await import('@uuli/memory');
const { openTurn, closeTurn } = await import('#lib/server/live/turn.ts');
const { handleLocalMcp } = await import('#lib/server/live/server.ts');
const { permitAsks, answerPermit } = await import('#lib/server/ai/permits.ts');
const { workflowPlan } = await import('#lib/server/workflows/adaptive.ts');
const { changePolicy, planState } = await import('#lib/server/workflows/autonomy.ts');
const { workers } = await import('#lib/server/workflows/active.ts');
const mem = await memory();
const db = mem.db;
const agent = { cli: 'codex' as const };
const access = {
  agent,
  sources: {},
  folders: [],
  liveReads: true,
  liveWrites: true,
  aiReadsText: true
};
await mem.setSetting('access', access);
const policy = { level: 'adapt', changes: 1, tokens: 10000, minutes: 30 };
const append = {
  op: 'append',
  role: 'review',
  name: 'Keyboard check',
  goal: 'Check keyboard access.',
  agentId: 'reader'
};
const specialist = {
  name: 'Art',
  specialty: 'Designer',
  responsibilities: 'Review the layout.',
  guardrails: 'No edits.'
};
async function fixture() {
  const parent = randomUUID(),
    child = randomUUID(),
    id = randomUUID(),
    taskId = randomUUID();
  await db.query("insert into chats(id,title,context) values($1,'Garden',null),($2,'Assess',$3)", [
    parent,
    child,
    'handoff:' + parent
  ]);
  const step: Step = {
    id: 'first',
    name: 'Assess',
    agentId: 'reader',
    role: 'research',
    goal: 'Read the brief',
    briefTemplate: '',
    gate: 'auto',
    interaction: 'autonomous',
    parallelism: 'single',
    resultsOnly: true,
    dependsOn: [],
    workspace: { mode: 'new_worktree' },
    workers: [
      {
        id: 'reader',
        instructions: 'Plan',
        target: { cli: 'codex', mode: 'plan', profileId: 'local' }
      }
    ]
  };
  await db.query(
    "insert into workflow_runs(id,parent_chat_id,title,status,stages) values ($1,$2,'Garden','running',$3)",
    [id, parent, JSON.stringify([step])]
  );
  const task = (
    await db.query<Task>(
      "insert into workflow_tasks(id,run_id,stage_id,agent_id,child_chat_id,title,brief,target,status,workspace) values($1,$2,'first','reader',$3,'Garden','Read',$4,'running',$5) returning *",
      [
        taskId,
        id,
        child,
        JSON.stringify(step.workers[0].target),
        JSON.stringify({ claim: randomUUID() })
      ]
    )
  ).rows[0];
  const current = async () =>
    (await db.query<Run>('select * from workflow_runs where id=$1', [id])).rows[0];
  const turn = openTurn({
    agent,
    access,
    chat: parent,
    firstLine: 1,
    now: new Date(),
    question: 'Please check keyboard access too'
  })!;
  turn.handoffParent = true;
  const edit = (version: number, change: object = append, extra = {}) =>
    workflowPlan(turn, {
      action: 'change',
      runId: id,
      version,
      change,
      reason: 'Verify accessible controls',
      ...extra
    });
  const review = async (allow: boolean, before?: () => Promise<unknown>) => {
    for (let n = 0; n < 200; n++) {
      const ask = permitAsks().find((a) => a.chat === parent);
      if (ask) {
        assert.ok(ask.local?.planChange);
        await before?.();
        assert.ok(answerPermit(ask.id, ask.code, allow));
        return;
      }
      await delay(10);
    }
    assert.fail('Expected a plan change in parent chat');
  };
  return { id, child, task, current, turn, edit, review };
}
test('the parent can inspect a real plan through MCP and approve one change without restarting work', async () => {
  const { id, current, turn, edit, review } = await fixture();
  try {
    const response = await handleLocalMcp(
      new Request('http://127.0.0.1/mcp/local', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: 'Bearer ' + turn.token,
          'mcp-protocol-version': '2025-06-18'
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'workflow_plan', arguments: { action: 'inspect', runId: id } }
        })
      })
    );
    const body = await response.json();
    assert.match(JSON.stringify(body), /Assess/);
    assert.doesNotMatch(JSON.stringify(body), /profileId/);
    const { localCatalog } = await import('#lib/server/ai/local-catalog.ts');
    const catalog = await localCatalog(turn);
    for (const name of ['workflow_plan', 'manage_handoffs', 'handoff_status']) {
      assert.equal(catalog?.spec.tools.find((t) => t.name === name)?.deferLoading, false);
    }
    const status = await catalog!.call('handoff_status', {}, turn.signal);
    assert.match(JSON.stringify(status), /workflow_plan/);
    assert.match(JSON.stringify(status), /manage_handoffs/);
    const started = edit(1);
    await review(true);
    assert.equal((await started).actionOutcome, 'changed');
    assert.equal((await current()).stages.length, 2);
    assert.equal((await edit(1)).actionOutcome, undefined);
    const history = await planState(db, id);
    assert.equal(history.changes[0].automatic, false);
    assert.equal(history.changes[0].outcome, 'applied');
    assert.equal(
      (await db.query('select id from workflow_tasks where run_id=$1', [id])).rows.length,
      1
    );
  } finally {
    closeTurn(turn);
  }
});
test('cached tokens count once toward the next plan decision, without interrupting active work', async () => {
  const { id, current, turn, edit, review } = await fixture();
  try {
    await changePolicy({
      action: 'autonomy',
      runId: id,
      version: 1,
      autonomy: { ...policy, level: 'own' }
    });
    await db.query(
      "insert into egress(id,at,purpose,to_ai,bytes,tokens,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,run_id,ok) values($1,now(),'chat','codex',10,10000,9500,500,8000,1000,$2,true)",
      [randomUUID(), id]
    );
    assert.equal((await current()).status, 'running');
    assert.equal(permitAsks().length, 0);
    const request = edit(2);
    await review(true);
    assert.equal((await request).actionOutcome, 'changed');
    assert.equal((await planState(db, id)).changes.at(-1)?.automatic, false);
    assert.equal((await current()).status, 'running');
  } finally {
    closeTurn(turn);
  }
});
test('Adapt spends the last change once under concurrency, then asks. Own can add a scoped specialist.', async () => {
  const { id, current, turn, edit, review } = await fixture();
  try {
    await changePolicy({ action: 'autonomy', runId: id, version: 1, autonomy: policy });
    const results = await Promise.all([edit(2), edit(2)]);
    assert.equal(
      results.filter((r) => r.actionOutcome === 'changed').length,
      1,
      JSON.stringify(results)
    );
    const next = { ...append, name: 'Contrast check', agentId: undefined };
    const request = edit(3, next, { specialist });
    await review(false);
    assert.equal((await request).actionOutcome, undefined);
    assert.equal((await current()).stages.length, 2);
    await changePolicy({
      action: 'autonomy',
      runId: id,
      version: 3,
      autonomy: { ...policy, level: 'own', changes: 3 }
    });
    const changed = await edit(4, next, { specialist, reason: 'Validate color choices' });
    assert.equal(changed.actionOutcome, 'changed', JSON.stringify(changed));
    const art = (await current()).stages.at(-1)!.workers[0];
    assert.equal(art.standIn?.name, 'Art');
    assert.equal(art.target.mode, 'plan');
    assert.equal(art.target.profileId, 'local');
    assert.equal((await planState(db, id)).changes.at(-1)?.automatic, true);
  } finally {
    closeTurn(turn);
  }
});
test('only active senders post updates and proposals, with parent approval and a fresh version', async () => {
  const { id, current, turn, task, child, review } = await fixture();
  const worker = { task, run: await current(), controller: new AbortController() };
  workers.set(child, worker);
  const childTurn = openTurn({ agent, access, chat: child, firstLine: 1, now: new Date() })!;
  const post = () =>
    workflowPlan(
      childTurn,
      { action: 'update', message: 'I found the acceptance examples.' },
      worker
    );
  try {
    assert.equal((await post()).actionOutcome, 'changed');
    assert.equal((await post()).actionOutcome, undefined);
    const pending = workflowPlan(
      childTurn,
      { action: 'change', version: 1, change: append, reason: 'Check accessibility' },
      worker
    );
    await review(true, () =>
      db.query('update workflow_runs set version=version+1 where id=$1', [id])
    );
    assert.equal((await pending).actionOutcome, undefined);
    assert.equal((await current()).stages.length, 1);
    await db.query("update workflow_tasks set workspace='{}' where id=$1", [task.id]);
    assert.equal(
      (await workflowPlan(childTurn, { action: 'inspect' }, worker)).actionOutcome,
      undefined
    );
    await db.query('update chats set title_private=true where id=$1', [child]);
    assert.equal(
      (await workflowPlan(turn, { action: 'inspect', runId: id })).actionOutcome,
      undefined
    );
  } finally {
    workers.delete(child);
    closeTurn(turn);
    closeTurn(childTurn);
  }
});

test('Team chat asks a single live worker, fences the question and waits for an actual update', async () => {
  const { id, current, turn, task, child } = await fixture();
  const run = await current();
  const worker: import('#lib/server/workflows/active.ts').Worker = {
    task,
    run,
    controller: new AbortController(),
    pendingInput: () => false
  };
  const notifications: string[] = [];
  worker.steer = async (text) => {
    notifications.push(text);
    return 'sent';
  };
  const childTurn = openTurn({ agent, access, chat: child, firstLine: 1, now: new Date() })!;
  workers.set(child, worker);
  const question = {
    action: 'ask',
    runId: id,
    stepId: task.stage_id,
    message: 'How is the planting going?'
  };
  const send = () => workflowPlan(turn, question);
  const update = (message: string) =>
    workflowPlan(childTurn, { action: 'update', message }, worker);
  try {
    assert.equal((await send()).actionOutcome, undefined);
    turn.teamRun = id;
    assert.equal((await send()).actionOutcome, undefined);
    run.stages[0].coordinate = true;
    await db.query('update workflow_runs set stages=$2 where id=$1', [
      id,
      JSON.stringify(run.stages)
    ]);
    const inspected = await workflowPlan(turn, { action: 'inspect' });
    assert.match(inspected.lines[0].passage!.passage, /"canAsk":true/);
    assert.equal(
      (await workflowPlan(turn, { action: 'inspect', runId: randomUUID() })).actionOutcome,
      undefined
    );
    assert.equal((await workflowPlan(childTurn, question, worker)).actionOutcome, undefined);
    assert.equal(
      (await workflowPlan(turn, { ...question, change: append })).actionOutcome,
      undefined
    );
    for (const message of ['One.', 'Two.', 'Three.'])
      assert.equal((await update(message)).actionOutcome, 'changed');
    assert.equal((await update('Too many.')).actionOutcome, undefined);
    const sent = await Promise.all([send(), send()]);
    assert.equal(sent.filter((r) => r.actionOutcome === 'changed').length, 1);
    assert.equal(worker.teamUpdate, true);
    assert.equal(notifications.length, 1);
    assert.match(notifications[0], /team_message/);
    assert.doesNotMatch(notifications[0], /planting/);
    const events = async () =>
      (
        await db.query(
          "select payload from workflow_events where run_id=$1 and kind='team_update'",
          [id]
        )
      ).rows;
    assert.equal((await events()).length, 3);
    const { localCatalog } = await import('#lib/server/ai/local-catalog.ts');
    const catalog = await localCatalog(childTurn);
    const reply = JSON.stringify(await catalog!.call('team_message', {}, childTurn.signal));
    assert.match(reply, /their_words_/);
    assert.match(reply, /planting/);
    assert.doesNotMatch(
      JSON.stringify(await catalog!.call('team_message', {}, childTurn.signal)),
      /planting/
    );
    assert.equal((await update('Seeds are in.')).actionOutcome, 'changed');
    assert.equal((await update('Extra.')).actionOutcome, undefined);
    assert.equal((await events()).length, 4);
    assert.equal((await current()).version, 1);
    assert.equal(
      (await db.query('select id from workflow_tasks where run_id=$1', [id])).rows.length,
      1
    );
  } finally {
    workers.delete(child);
    closeTurn(turn);
    closeTurn(childTurn);
  }
});

test('Team chat refuses private, paused, stale and completed recipients and never replays on retry', async () => {
  const { id, current, turn, task, child } = await fixture();
  const { teamMessage } = await import('#lib/server/workflows/teammates.ts');
  const run = await current();
  run.stages[0].coordinate = true;
  await db.query('update workflow_runs set stages=$2 where id=$1', [
    id,
    JSON.stringify(run.stages)
  ]);
  turn.teamRun = id;
  const worker: import('#lib/server/workflows/active.ts').Worker = {
    task,
    run,
    controller: new AbortController(),
    pendingInput: () => false
  };
  const send = () =>
    workflowPlan(turn, {
      action: 'ask',
      runId: id,
      stepId: task.stage_id,
      message: 'How is the planting going?'
    });
  try {
    assert.equal((await send()).actionOutcome, undefined);
    workers.set(child, worker);
    await db.query('update chats set title_private=true where id=$1', [child]);
    assert.equal((await send()).actionOutcome, undefined);
    await db.query('update chats set title_private=false where id=$1', [child]);
    await db.query("update workflow_tasks set status='completed' where id=$1", [task.id]);
    assert.equal((await send()).actionOutcome, undefined);
    await db.query("update workflow_tasks set status='running', workspace='{}' where id=$1", [
      task.id
    ]);
    assert.equal((await send()).actionOutcome, undefined);
    await db.query('update workflow_tasks set workspace=$2 where id=$1', [
      task.id,
      JSON.stringify(task.workspace)
    ]);
    worker.pendingInput = () => true;
    assert.equal((await send()).actionOutcome, undefined);
    worker.pendingInput = () => false;
    assert.equal((await send()).actionOutcome, 'changed');
    assert.ok(worker.teamUpdate);
    await mem.setSetting('access', { ...access, privateMode: true });
    assert.equal((await teamMessage(worker, () => true)).actionOutcome, undefined);
    await mem.setSetting('access', access);
    const retry = { ...worker };
    workers.set(child, retry);
    assert.doesNotMatch(JSON.stringify(await teamMessage(retry, () => true)), /planting/);
  } finally {
    await mem.setSetting('access', access);
    workers.delete(child);
    closeTurn(turn);
  }
});
