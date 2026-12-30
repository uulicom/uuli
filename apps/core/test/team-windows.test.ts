import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { useThrowawayHome } from './home.ts';
import { projectFixture } from './preset-fixture.ts';
import * as platform from '@uuli/platform';
useThrowawayHome('team-windows', { scan: true, tmp: true });
// Simulate a desktop without a team Git backend.
mock.module('@uuli/platform', {
  exports: {
    ...platform,
    available: (id: platform.FeatureId, os?: platform.Os) =>
      id !== 'team-git' && platform.available(id, os)
  }
});
const { parentTurn, mem, db, access } = await import('./worker-fixture.ts');
const { createChat } = await import('#lib/server/chats.ts');
const { projectKey } = await import('#lib/server/folder-defaults.ts');
const { closeTurn } = await import('#lib/server/live/turn.ts');
const { permitAsks } = await import('#lib/server/ai/permits.ts');
const { destination } = await import('#lib/server/live/start-chats.ts');
const { orchestration } = await import('#lib/server/workflows/tools.ts');
const { answerHandoff } = await import('#lib/server/workflows/proposals.ts');
const { launchBatch } = await import('#lib/server/workflows/library.ts');
const { launchParallel } = await import('#lib/server/workflows/parallel.ts');
const { provisionWorker } = await import('#lib/server/workflows/git-handoff.ts');
const path = projectFixture('Orchard');
await mem.setSetting('access', { ...access, liveWrites: true });
const request = { who: { provider: 'claude' }, task: 'Inspect the orchard.' };
const { commitProposal } = await import('#lib/server/workflows/proposals.ts');
test('An unsupported desktop preflights project requests before a launch card, checkout or run', async (t) => {
  const { id } = await createChat({});
  const turn = await parentTurn(t, id);
  assert.equal(await destination(id, turn.list!.line!, turn, path), undefined);
  for (const choice of [
    { mode: 'ask' },
    { worktree: 'new' },
    { projectName: 'Orchard' },
    { who: { provider: 'claude', mode: 'auto' } }
  ]) {
    const result = await orchestration(turn, 'spawn_worker', { ...request, ...choice });
    assert.ok(result.refused);
    assert.match(JSON.stringify(result), /worktree_create_failed/);
  }
  assert.equal(permitAsks().length, 0);
  await assert.rejects(launchParallel({}, [], []), { status: 409 });
  await assert.rejects(launchBatch({}, []), { status: 409 });
  await assert.rejects(
    provisionWorker({
      chat: id,
      workerId: 'worker',
      runId: 'team',
      project: { path, baseBranch: 'HEAD' }
    }),
    { code: 'worktree_create_failed' }
  );
  assert.equal((await db.query('select id from workflow_runs')).rows.length, 0);
  assert.equal(existsSync(join(process.env.UULI_SCAN_HOME!, 'Uuli Worktrees')), false);
});
test('An unsupported desktop keeps Plan teams available with a linked project and no project access', async (t) => {
  const { id } = await createChat({});
  await mem.setSetting(projectKey(id), '~/Orchard');
  const turn = await parentTurn(t, id);
  const where = await destination(id, turn.list!.line!, turn);
  assert.ok(where);
  assert.equal(where.project, undefined);
  assert.equal(where.base, undefined);
  assert.equal(where.developer, undefined);
  const result = await orchestration(turn, 'spawn_worker', { ...request, worktree: 'none' });
  assert.ok(result.waiting, JSON.stringify(result));
  if (turn.handoffProposal) await commitProposal(turn.handoffProposal);
  closeTurn(turn);
  const [ask] = permitAsks();
  const envelope = ask.chats?.envelope;
  assert.equal(envelope?.posture, 'plan');
  assert.equal(envelope.project, undefined);
  assert.ok(!ask.chats?.offerProject && !ask.chats?.needsProject);
  await mem.setSetting('maxConcurrentWorkers', 0);
  assert.equal(await answerHandoff(ask.id, ask.code, true, { selected: [0], envelope }), 'started');
  assert.equal(
    (await db.query('select id from workflow_runs where parent_chat_id=$1', [id])).rows.length,
    1
  );
  assert.equal(existsSync(join(process.env.UULI_SCAN_HOME!, 'Uuli Worktrees')), false);
});
