import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { useThrowawayHome } from './home.ts';
useThrowawayHome('workflow-access-review', { scan: true });
const { team, parentTurn, access, mem, db, plan, provider } = await import('./worker-fixture.ts');
const { orchestration } = await import('#lib/server/workflows/tools.ts');
const { permitAsks, answerPermit, syncWorkflowInputs } = await import('#lib/server/ai/permits.ts');
const { closeTurn } = await import('#lib/server/live/turn.ts');
const { workerPermissionsCurrent, revokeWorkerPermissions } =
  await import('#lib/server/live/worker-grants.ts');
await mem.setSetting('access', access);
await mem.setSetting('maxConcurrentWorkers', 0);

function expectWait(result: { supportedNextActions: string[]; modelHint: string }) {
  assert.deepEqual(result.supportedNextActions, ['wait_for_user']);
  assert.match(result.modelHint, /Team chat/);
  assert.match(result.modelHint, /do not ask again/i);
}

async function blocked(t: TestContext, fixture?: Awaited<ReturnType<typeof team>>) {
  const a = fixture ?? (await team(t, ['completed', 'failed']));
  const turn = await parentTurn(t, a.parent);
  const runId = a.id;
  turn.teamRun = runId;
  const request = { runId, workerId: a.rows[0].id, message: 'Check the orchard again.' };
  revokeWorkerPermissions([a.parent]);
  const result = await orchestration(turn, 'message_worker', request);
  assert.ok(result.refused);
  const gap = JSON.parse(result.notes[0]);
  assert.equal(gap.runId, runId);
  assert.deepEqual(gap.supportedNextActions, ['request_access_review']);
  const input = { runId, operationId: gap.operationId };
  const review = () => orchestration(turn, 'request_access_review', input);
  const card = () => permitAsks().find((p) => p.chat === a.parent && p.local?.orchestration);
  async function open() {
    const pending = review();
    for (let i = 0; i < 200 && !card(); i++) await delay(10);
    const ask = card();
    if (!ask) assert.fail(JSON.stringify(await pending));
    assert.ok(ask.once);
    assert.deepEqual(
      ask.local!.orchestration!.runs.map((r) => r.id),
      [runId]
    );
    assert.equal(ask.local!.orchestration!.mode, 'plan');
    assert.ok(!JSON.stringify(ask).includes(request.message));
    return { pending, answer: (yes: boolean) => answerPermit(ask.id, ask.code, yes) };
  }
  return { ...a, turn, request, input, review, card, open };
}

test('the coordinating provider gets the decision through the same gated tool call', async (t) => {
  const a = await team(t, ['completed']);
  const turn = await parentTurn(t, a.parent);
  turn.coordinating = true;
  turn.teamRun = a.id;
  const { localCatalog } = await import('#lib/server/ai/local-catalog.ts');
  const tools = await localCatalog(turn, true);
  assert.ok(tools);
  const call = (name: string, args: object) => tools.call(name, args, turn.signal);
  revokeWorkerPermissions([a.parent]);
  const blocked = await call('check_workers', { runId: a.id });
  assert.ok(blocked.isError);
  const gap = JSON.parse(blocked.content![0].text!);
  assert.equal(gap.reasonCode, 'access_review_required');
  const input = { runId: a.id, operationId: gap.operationId };
  const pending = call('request_access_review', input);
  const card = () => permitAsks().find((p) => p.chat === a.parent && p.local?.orchestration);
  for (let i = 0; i < 200 && !card(); i++) await delay(10);
  const ask = card();
  if (!ask) assert.fail(JSON.stringify(await pending));
  assert.ok(answerPermit(ask.id, ask.code, true));
  const result = await pending;
  assert.ok(!result.isError, JSON.stringify(result));
  assert.equal(JSON.parse(result.content![0].text!).decision, 'approved');
  assert.deepEqual(await a.tasks(), a.rows);
  assert.ok(!(await call('check_workers', { runId: a.id })).isError);
});

test('a timed-out card cannot accept a late approval', async (t) => {
  const a = await blocked(t);
  const expiry = new AbortController();
  const timeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, 'timeout', (ms: number) =>
    ms === 300_000 ? expiry.signal : timeout(ms)
  );
  const { pending, answer } = await a.open();
  expiry.abort(new DOMException('Expired', 'TimeoutError'));
  assert.equal(answer(true), false);
  const result = await pending;
  const decision = JSON.parse(result.notes[0]);
  assert.equal(decision.decision, 'expired');
  expectWait(decision);
  assert.match(decision.modelHint, /renew access in Team chat/);
  assert.ok(!a.card());
  assert.equal((await a.current()).version, a.run.version);
});

test('one scoped approval returns to the parent without replay, then the provider explicitly continues', async (t) => {
  const a = await blocked(t);
  const { pending, answer } = await a.open();
  assert.equal(answer(true), true);
  assert.equal(answer(true), false);
  const result = await pending;
  assert.ok(!result.refused, JSON.stringify(result));
  const decision = JSON.parse(result.notes[0]);
  assert.equal(decision.decision, 'approved');
  assert.equal(decision.runId, a.id);
  assert.equal(decision.reviewedOperationId, a.input.operationId);
  assert.deepEqual(decision.resumedWorkers, []);
  assert.deepEqual(decision.supportedNextActions, ['check_workers']);
  assert.ok(!JSON.stringify(result).includes(provider.profileId));
  const after = await a.current();
  assert.equal(after.version, a.run.version + 1);
  assert.deepEqual(after.stages[0].envelope, { ...plan, version: plan.version + 1 });
  for (const s of after.stages) assert.ok(workerPermissionsCurrent(s.permissions!, a.parent));
  assert.deepEqual(await a.tasks(), a.rows);
  assert.ok((await a.review()).refused);
  assert.ok(!(await orchestration(a.turn, 'check_workers', { runId: a.id })).refused);
  assert.ok(!(await orchestration(a.turn, 'message_worker', a.request)).refused);
  assert.equal((await a.tasks())[0].stage_attempt, 2);
  assert.equal((await a.tasks())[1].stage_attempt, 1);
});

test('concurrent requests, new operations and later turns cannot repeat a refusal', async (t) => {
  const a = await blocked(t);
  const other = await parentTurn(t, a.parent);
  const another = JSON.parse(
    (await orchestration(other, 'check_workers', { runId: a.id })).notes[0]
  );
  const { pending, answer } = await a.open();
  assert.ok((await a.review()).refused);
  assert.ok(
    (
      await orchestration(other, 'request_access_review', {
        runId: a.id,
        operationId: another.operationId
      })
    ).refused
  );
  assert.equal(answer(false), true);
  assert.equal(answer(true), false);
  const result = await pending;
  assert.ok(result.refused);
  const decision = JSON.parse(result.notes[0]);
  assert.equal(decision.decision, 'denied');
  expectWait(decision);
  assert.match(decision.modelHint, /stays off unless the user changes it in Team chat/);
  const next = await parentTurn(t, a.parent);
  const gap = JSON.parse((await orchestration(next, 'check_workers', { runId: a.id })).notes[0]);
  expectWait(gap);
  assert.ok(
    (
      await orchestration(next, 'request_access_review', {
        runId: a.id,
        operationId: gap.operationId
      })
    ).refused
  );
  assert.ok(!a.card());
  assert.deepEqual(await a.tasks(), a.rows);
  assert.equal((await a.current()).version, a.run.version);
});

test('an eligible review can become unavailable before a card opens', async (t) => {
  const a = await blocked(t);
  await db.query('update workflow_runs set version=version+1 where id=$1', [a.id]);
  const result = await a.review();
  assert.ok(result.refused);
  const decision = JSON.parse(result.notes[0]);
  assert.equal(decision.decision, 'unavailable');
  expectWait(decision);
  assert.match(decision.modelHint, /renew access in Team chat/);
  assert.ok(!a.card());
  assert.deepEqual(await a.tasks(), a.rows);
});

for (const status of ['interrupted', 'paused_quota'] as const) {
  test('renewal leaves the worker paused until an explicit message: ' + status, async (t) => {
    const run = await team(t, [status]);
    await db.query('update workflow_runs set status=$2 where id=$1', [run.id, status]);
    const a = await blocked(t, run);
    const { pending, answer } = await a.open();
    assert.ok(answer(true));
    assert.equal(JSON.parse((await pending).notes[0]).decision, 'approved');
    assert.equal((await a.current()).status, status);
    assert.deepEqual(await a.tasks(), a.rows);
    assert.ok(!(await orchestration(a.turn, 'message_worker', a.request)).refused);
    const [task] = await a.tasks();
    assert.equal(task.status, 'queued');
    assert.equal(task.stage_attempt, a.rows[0].stage_attempt + 1);
  });
}

test('renewal restores a waiting question without answering it', async (t) => {
  const run = await team(t, ['waiting_user']);
  const question = 'Which orchard should I review?';
  await db.query("update workflow_runs set status='needs_user' where id=$1", [run.id]);
  await db.query('update workflow_tasks set receipt=$2 where id=$1', [
    run.rows[0].id,
    JSON.stringify({ summary: 'Waiting for a choice.', guidance: question })
  ]);
  t.after(() => syncWorkflowInputs([], run.id));
  const before = await run.tasks();
  const a = await blocked(t, run);
  const { pending, answer } = await a.open();
  assert.ok(answer(true));
  assert.equal(JSON.parse((await pending).notes[0]).decision, 'approved');
  const card = permitAsks().find((p) => p.local?.workflowInput?.taskId === run.rows[0].id);
  assert.equal(card?.questions?.[0].question, question);
  const reply = await orchestration(a.turn, 'message_worker', a.request);
  assert.equal(JSON.parse(reply.lines[0].passage!.passage).question, question);
  assert.equal((await a.current()).status, 'needs_user');
  assert.deepEqual(await a.tasks(), before);
});

for (const change of ['closed', 'version', 'revoked', 'hidden']) {
  test('the review expires when the parent or scope changes: ' + change, async (t) => {
    const a = await blocked(t);
    const { pending, answer } = await a.open();
    if (change === 'closed') closeTurn(a.turn);
    if (change === 'version')
      await db.query('update workflow_runs set version=version+1 where id=$1', [a.id]);
    if (change === 'revoked') revokeWorkerPermissions([a.parent]);
    if (change === 'hidden')
      await db.query('update chats set title_private=true where id=$1', [a.rows[1].child_chat_id]);
    assert.equal(answer(true), change !== 'closed');
    const result = await pending;
    assert.ok(result.refused);
    assert.equal(JSON.parse(result.notes[0]).decision, 'expired');
    assert.ok(!workerPermissionsCurrent((await a.current()).stages[0].permissions!, a.parent));
    assert.deepEqual(await a.tasks(), a.rows);
    assert.ok(!a.card());
  });
}

test('the blocked operation stays with its parent turn and cannot request a wider scope', async (t) => {
  const a = await blocked(t);
  const b = await team(t, ['completed'], a.parent);
  for (const turn of [await parentTurn(t, a.parent), await parentTurn(t, a.rows[0].child_chat_id!)])
    assert.ok((await orchestration(turn, 'request_access_review', a.input)).refused);
  for (const extra of [
    { runId: b.id },
    { operationId: crypto.randomUUID() },
    { mode: 'auto' },
    { allowPackageInstalls: true }
  ])
    assert.ok(
      (await orchestration(a.turn, 'request_access_review', { ...a.input, ...extra })).refused
    );
  assert.ok(!a.card());
  const c = await team(t, ['queued']);
  revokeWorkerPermissions([c.parent]);
  const result = await orchestration(await parentTurn(t, c.parent), 'check_workers', {
    runId: c.id
  });
  const gap = JSON.parse(result.notes[0]);
  expectWait(gap);
  assert.match(gap.modelHint, /renew access in Team chat/);
});

test('Auto cannot turn a revocation into a new approval or a waiting card', async (t) => {
  const a = await team(t, ['completed']);
  const turn = await parentTurn(t, a.parent);
  turn.mode = 'auto';
  turn.teamRun = a.id;
  revokeWorkerPermissions([a.parent]);
  const result = await orchestration(turn, 'check_workers', { runId: a.id });
  assert.ok(result.refused);
  expectWait(JSON.parse(result.notes[0]));
  assert.ok(!permitAsks().some((p) => p.chat === a.parent));
  assert.equal((await a.current()).version, a.run.version);
});
