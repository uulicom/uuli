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
