import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
useThrowawayHome('workflow-amend', { scan: true });
const { parentTurn, team, mem, db, access, plan } = await import('./worker-fixture.ts');
const { orchestration } = await import('#lib/server/workflows/tools.ts');
const { closeTurn } = await import('#lib/server/live/turn.ts');
const { permitAsks } = await import('#lib/server/ai/permits.ts');
const { answerHandoff } = await import('#lib/server/workflows/proposals.ts');
await mem.setSetting('access', access);
await mem.setSetting('maxConcurrentWorkers', 0);
const request = { who: { provider: 'claude' }, task: 'Inspect the orchard.', worktree: 'none' };
const { commitProposal } = await import('#lib/server/workflows/proposals.ts');
test('the parent can add, order and reuse temporary specialists without restarting or reauthorizing live work', async (t) => {
  const a = await team(t);
  const turn = await parentTurn(t, a.parent);
  const add = (task: string, afterWorkerIds: string[]) =>
    orchestration(turn, 'spawn_worker', {
      ...request,
      who: {
        provider: 'claude',
        name: task === 'Draft' ? 'Pat' : 'Robin',
        role: task === 'Draft' ? 'Visual design' : 'Visual-design specialist'
      },
      task,
      afterWorkerIds
    });
  const results = await Promise.all([add('Draft', []), add('Sketch', [a.rows[0].id])]);
  for (const result of results) {
    assert.ok(!result.refused && !result.waiting, JSON.stringify(result));
  }
  assert.deepEqual(permitAsks(), []);
  const [first, one, two] = await a.tasks();
  assert.equal(first.id, a.rows[0].id);
  assert.equal(first.status, 'running');
  assert.equal(one.status, 'queued');
  assert.equal(two.status, 'queued');
  assert.ok(one.agent_id.startsWith('standin-'));
  assert.equal(two.agent_id, one.agent_id);
  const stages = (await a.current()).stages;
  assert.deepEqual(stages.find((s) => s.name === 'Sketch')?.dependsOn, [first.id]);
  assert.equal(
    (await db.query('select id from agents where id=$1', [one.agent_id])).rows.length,
    0
  );
});

test('nonexistent, invalid and cross-team dependencies cannot partially mutate work or mint grants', async (t) => {
  const a = await team(t);
  const b = await team(t);
  const turn = await parentTurn(t, a.parent);
  for (const change of [
    { afterWorkerIds: ['missing'] },
    { worktree: { sharedWithWorkerId: b.rows[0].id } },
    { worktree: { fromWorkerId: b.rows[0].id } },
    { who: 'unknown-agent' },
    { who: { provider: 'claude', model: 'unknown-provider-model' } }
  ]) {
    const result = await orchestration(turn, 'spawn_worker', { ...request, ...change });
    assert.ok(result.refused, JSON.stringify(result));
  }
  assert.equal((await a.tasks()).length, 1);
  assert.equal((await a.current()).version, a.run.version);
  assert.equal(permitAsks().length, 0);
});

test('when concurrent additions reach the worker budget, only the extra work needs a fresh review', async (t) => {
  const a = await team(t, ['running'], undefined, { ...plan, softBudget: { maxWorkers: 2 } });
  const turn = await parentTurn(t, a.parent);
  const add = () => orchestration(turn, 'spawn_worker', request);
  const results = await Promise.all([add(), add()]);
  assert.equal(results.filter((r) => r.waiting).length, 1, JSON.stringify(results));
  assert.equal((await a.tasks()).length, 2);
  if (turn.handoffProposal) await commitProposal(turn.handoffProposal);
  closeTurn(turn);
  const [card] = permitAsks();
  assert.equal(card.chats!.previousEnvelope!.softBudget!.maxWorkers, 2);
  assert.equal(card.chats!.envelope!.softBudget!.maxWorkers, 3);
  assert.equal(
    await answerHandoff(card.id, card.code, true, {
      selected: [0],
      envelope: card.chats!.envelope
    }),
    'started'
  );
  const { stages } = await a.current();
  assert.equal(stages.length, 3);
  assert.equal(stages[0].envelope?.version, 2);
  assert.equal(stages[0].envelope?.softBudget?.maxWorkers, 3);
  assert.equal((await a.tasks())[0].status, 'running');
});
