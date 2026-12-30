import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
useThrowawayHome('chat-handoff', { scan: true });
const { parentTurn, mem, db, access } = await import('./worker-fixture.ts');
const { createChat } = await import('#lib/server/chats.ts');
const { closeTurn } = await import('#lib/server/live/turn.ts');
const { orchestration } = await import('#lib/server/workflows/tools.ts');
const { answerHandoff, restoreHandoffs, proposalNotes } =
  await import('#lib/server/workflows/proposals.ts');
const { permitAsks, removeHandoff } = await import('#lib/server/ai/permits.ts');
const { setTimeout: delay } = await import('node:timers/promises');
const { queueIdle } = await import('#lib/server/workflows/runner.ts');
await mem.setSetting('access', access);
const survey = { who: { provider: 'claude' }, task: 'Inspect the orchard.', worktree: 'none' };

const { commitProposal } = await import('#lib/server/workflows/proposals.ts');
test('a saved launch survives turn closure. Stale codes, added providers, changed scope and duplicate replies never start additional work', async (t) => {
  const { id } = await createChat({});
  const turn = await parentTurn(t, id);
  const result = await orchestration(turn, 'spawn_worker', survey);
  assert.ok(result.waiting, JSON.stringify(result));
  assert.equal(permitAsks().length, 0);
  if (turn.handoffProposal) await commitProposal(turn.handoffProposal);
  closeTurn(turn);
  const [initial] = permitAsks();
  assert.ok(initial.chats);
  removeHandoff(initial.id);
  await restoreHandoffs();
  const [card] = permitAsks();
  assert.equal(card.id, initial.id);
  assert.notEqual(card.code, initial.code);
  const envelope = card.chats!.envelope!;
  const choice = { selected: [0], envelope };
  assert.equal(await answerHandoff(card.id, initial.code, true, choice), false);
  assert.equal(await answerHandoff(card.id, card.code, true, { ...choice, selected: [] }), false);
  for (const change of [
    { posture: 'auto_worktree' },
    { project: { path: '/other', baseBranch: 'main' } },
    { version: envelope.version + 1 },
    {
      approvedProviders: [...envelope.approvedProviders, { cli: 'codex', profileId: 'unavailable' }]
    }
  ]) {
    assert.equal(
      await answerHandoff(card.id, card.code, true, {
        ...choice,
        envelope: { ...envelope, ...change }
      }),
      'stale'
    );
  }
  await mem.setSetting('maxConcurrentWorkers', 0);
  const start = () => answerHandoff(card.id, card.code, true, choice);
  const claimed = await Promise.all([start(), start()]);
  assert.deepEqual(claimed.sort(), [false, 'started']);
  assert.equal(await start(), false);
  for (let i = 0; i < 100 && !queueIdle(); i++) await delay(10);
  assert.ok(queueIdle());
  assert.equal(
    (await db.query('select id from workflow_runs where parent_chat_id=$1', [id])).rows.length,
    1
  );
  assert.equal(permitAsks().length, 0);
  assert.deepEqual(await proposalNotes(db, id), []);
});

test('access withdrawal and a declined review leave no launched team', async (t) => {
  const { id } = await createChat({});
  const turn = await parentTurn(t, id);
  const result = await orchestration(turn, 'spawn_worker', survey);
  assert.ok(result.waiting);
  if (turn.handoffProposal) await commitProposal(turn.handoffProposal);
  closeTurn(turn);
  const [ask] = permitAsks();
  await mem.setSetting('access', { ...access, liveReads: false });
  const selection = { selected: [0], envelope: ask.chats!.envelope };
  assert.equal(await answerHandoff(ask.id, ask.code, true, selection), 'stale');
  await mem.setSetting('access', access);
  assert.equal(await answerHandoff(ask.id, ask.code, false), 'declined');
  assert.equal(await answerHandoff(ask.id, ask.code, true, selection), false);
  assert.equal(
    (await db.query('select id from workflow_runs where parent_chat_id=$1', [id])).rows.length,
    0
  );
  assert.match((await proposalNotes(db, id)).join(' '), /declined/);
});

test('provider worker requests resolve only against available profiles and valid model choices', async () => {
  const { resolveWorker, workerSpec } = await import('#lib/server/workflows/spec.ts');
  const agents: import('@uuli/contract').AgentDefinition[] = [];
  const opus = { provider: 'claude', model: 'opus', reasoning: 'high', mode: 'auto' } as const;
  const profile = {
    id: 'private-profile',
    label: 'Profile',
    cli: 'claude' as const,
    models: [{ id: 'opus', efforts: ['high'], defaultEffort: 'high' }],
    saved: { model: '', effort: '' },
    inherited: { model: 'opus', effort: 'high' }
  };
  assert.match(
    resolveWorker(opus, [{ ...profile, signInId: 'expired' }], agents, true).problem!,
    /Sign in to Claude/
  );
  assert.match(resolveWorker(opus, [profile], agents, false).problem!, /Developer Mode/);
  for (const bad of [
    { model: 'unknown' },
    { reasoning: 'persistent' },
    { reasoning: 'other' },
    { agentId: 'builtin-builder' }
  ]) {
    assert.ok(resolveWorker({ ...opus, ...bad }, [profile], agents, true).problem);
  }
  assert.equal(agents.length, 0);
  const { agentId } = resolveWorker(opus, [profile], agents, true);
  assert.equal(agents.length, 1);
  assert.deepEqual(workerSpec(agentId, agents[0].target), opus);
  assert.equal(workerSpec('builtin-builder', agents[0].target), undefined);
  const agy = {
    ...profile,
    cli: 'agy' as const,
    models: [{ id: 'gemini-4-neon', efforts: ['medium', 'high', 'xhigh'], defaultEffort: 'high' }],
    inherited: { model: 'gemini-4-neon', effort: 'high' }
  };
  for (const reasoning of [undefined, 'high', 'xhigh']) {
    const selected = resolveWorker({ provider: 'agy', reasoning }, [agy], agents, false);
    assert.equal(
      agents.find((a) => a.id === selected.agentId)?.target.effort,
      reasoning ?? 'medium'
    );
  }
  for (const cli of ['ollama', 'lmstudio', 'grok', 'agy'] as const) {
    const connected = {
      ...profile,
      cli,
      models: [{ id: 'example', efforts: [], defaultEffort: '' }],
      inherited: { model: 'example', effort: '' }
    };
    const selected = resolveWorker({ provider: cli, model: 'example' }, [connected], agents, false);
    assert.equal(agents.find((a) => a.id === selected.agentId)?.target.cli, cli);
  }
});

test('stopping a draft declines it even across a permit stream reconnect', async (t) => {
  const { id } = await createChat({});
  const turn = await parentTurn(t, id);
  assert.ok((await orchestration(turn, 'spawn_worker', survey)).waiting);
  closeTurn(turn);
  await delay(10);
  await restoreHandoffs();
  const { rows } = await db.query('select status from workflow_proposals where id=$1', [
    turn.handoffProposal
  ]);
  assert.deepEqual(rows, [{ status: 'declined' }]);
  assert.ok(!permitAsks().some((card) => card.chat === id));
});
