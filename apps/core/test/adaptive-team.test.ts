import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
import type { RunEnvelope } from '#lib/server/workflows/envelope.ts';
useThrowawayHome('adaptive-team', { scan: true });
const { team, parentTurn, mem, access, plan, provider } = await import('./worker-fixture.ts');
const { requireScope, reviewEnvelope } = await import('#lib/server/workflows/envelope.ts');
const { checkWorker } = await import('#lib/server/workflows/runner.ts');
const { setRunMode } = await import('#lib/server/workflows/modes.ts');
const { workers } = await import('#lib/server/workflows/active.ts');
const { orchestration } = await import('#lib/server/workflows/tools.ts');
await mem.setSetting('access', access);
const project = { path: '/orchard', baseBranch: 'main' };
const scope: RunEnvelope = { ...plan, posture: 'auto_worktree', project };
test('approved access binds the project, base, posture, profile and budget independently', () => {
  const approved = reviewEnvelope(scope, scope, [provider], true);
  assert.deepEqual(approved, scope);
  assert.equal(
    reviewEnvelope({ ...scope, autoForAll: true }, scope, [provider], true).autoForAll,
    true
  );
  assert.throws(
    () => reviewEnvelope({ ...scope, posture: 'ask', autoForAll: true }, scope, [provider], true),
    { code: 'permission_denied' }
  );
  for (const change of [
    { version: 2 },
    { project: { ...project, path: '/elsewhere' } },
    { project: { ...project, baseBranch: 'other' } }
  ])
    assert.throws(() => reviewEnvelope({ ...scope, ...change }, scope, [provider], true), {
      code: 'permission_denied'
    });
  assert.throws(() => reviewEnvelope(scope, scope, [provider], false), {
    code: 'permission_denied'
  });
  assert.throws(() => reviewEnvelope(scope, scope, [], true), { code: 'permission_denied' });
  const bounded = { ...scope, softBudget: { maxWorkers: 3, maxMinutes: 4 } };
  requireScope(bounded, provider, 3, 0, 239999);
  assert.throws(() => requireScope(bounded, provider, 4, 0, 100), { code: 'envelope_exceeded' });
  assert.throws(() => requireScope(bounded, provider, 3, 0, 240000), { code: 'envelope_exceeded' });
  assert.throws(() => requireScope(bounded, { ...provider, cli: 'codex' }, 0, 0, 0), {
    code: 'permission_denied'
  });
  assert.throws(() => requireScope(undefined, provider, 0, 0), { code: 'envelope_missing' });
  assert.throws(() => requireScope(plan, { ...provider, mode: 'ask' }, 0, 0), {
    code: 'envelope_exceeded'
  });
});

test('reselecting Auto retains approved, denied and legacy install limits until downgrade', async (t) => {
  for (const flags of [
    { allowPackageInstalls: true },
    { allowPackageInstalls: false },
    { allowDependencySetup: true as const }
  ]) {
    const a = await team(t, ['queued'], undefined, { ...scope, ...flags, autoForAll: true });
    const change = async (mode: string) => {
      await setRunMode({ runId: a.id, version: (await a.current()).version, mode });
      return (await a.current()).stages[0].envelope!;
    };
    const same = await change('auto');
    assert.equal(same.allowPackageInstalls, flags.allowPackageInstalls);
    assert.equal(same.allowDependencySetup, flags.allowDependencySetup);
    const lower = await change('ask');
    assert.equal(lower.allowPackageInstalls, undefined);
    assert.equal(lower.allowDependencySetup, undefined);
    assert.equal(lower.autoForAll, undefined);
  }
});

test('mode changes cannot renew revoked children or refresh removed providers', async (t) => {
  const { revokeWorkerPermissions } = await import('#lib/server/live/worker-grants.ts');
  const { applyLiveModes } = await import('#lib/server/workflows/modes.ts');
  const { teamAccessExpired } = await import('#lib/server/workflows/runner.ts');
  const a = await team(t, ['running', 'queued'], undefined, scope);
  const child = a.rows[1].child_chat_id!;
  revokeWorkerPermissions([child]);
  await setRunMode({ runId: a.id, version: a.run.version, mode: 'auto' });
  const run = await a.current();
  assert.ok(teamAccessExpired(run.stages[0].permissions!, a.parent, a.rows));
  assert.throws(() => checkWorker(run, a.rows[1]), { code: 'permission_denied' });
  const task = (await a.tasks())[0];
  workers.set(task.child_chat_id!, { task, run: a.run, controller: new AbortController() });
  run.stages[0].envelope!.approvedProviders = [];
  applyLiveModes(run);
  assert.equal(task.target.mode, 'plan');
  assert.throws(() => checkWorker(run, task), { code: 'permission_denied' });
});

test('a versioned access change reaches active and queued workers, never already completed work', async (t) => {
  const a = await team(t, ['running', 'queued', 'completed'], undefined, scope);
  const controller = new AbortController();
  const live = { controller, task: a.rows[0], run: a.run };
  workers.set(live.task.child_chat_id!, live);
  const request = { runId: a.id, version: a.run.version, mode: 'auto' };
  const results = await Promise.allSettled([setRunMode(request), setRunMode(request)]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.deepEqual(
    (await a.tasks()).map((task) => task.target.mode),
    ['auto', 'auto', 'plan']
  );
  assert.equal(live.task.target.mode, 'auto');
  const current = await a.current();
  assert.equal(current.stages[0].envelope?.version, scope.version + 1);
  assert.equal((await setRunMode({ ...request, version: current.version, mode: 'plan' })).count, 2);
  assert.deepEqual(
    (await a.tasks()).map((task) => task.target.mode),
    ['plan', 'plan', 'plan']
  );
  assert.equal(live.task.target.mode, 'plan');
  assert.ok(!controller.signal.aborted);
  assert.ok((await a.current()).stages.every((s) => s.permissions?.envelope?.posture === 'plan'));
});

test('a read-only worker never borrows a writing sibling’s scope, even through a mode update', async (t) => {
  const a = await team(t, ['running'], undefined, scope);
  a.run.stages[0].resultsOnly = true;
  assert.throws(
    () => checkWorker(a.run, { ...a.rows[0], target: { ...a.rows[0].target, mode: 'auto' } }),
    { code: 'permission_denied' }
  );
  const b = await team(t, ['running']);
  const turn = await parentTurn(t, b.parent);
  for (const mode of ['ask', 'auto']) {
    assert.ok((await orchestration(turn, 'control_workers', { action: 'set_mode', mode })).refused);
    assert.ok(
      (
        await orchestration(turn, 'message_worker', {
          workerId: b.rows[0].id,
          message: 'Edit the spreadsheet.',
          mode
        })
      ).refused
    );
  }
  assert.equal((await b.current()).version, b.run.version);
  assert.equal((await b.tasks())[0].target.mode, 'plan');
});

test('Auto for all requires an unambiguous login for each additional provider and preserves limits', async () => {
  const { autoForAll } = await import('#lib/permits/run-access.ts');
  const { assignmentMode } = await import('#lib/server/workflows/envelope.ts');
  const value = {
    ...scope,
    posture: 'ask' as const,
    allowLocalPreviews: false,
    softBudget: { maxWorkers: 7, maxMinutes: 12 }
  };
  const providers = ['work', 'studio'].map((profileId) => ({
    cli: 'codex',
    profileId,
    label: profileId
  }));
  const batch = { tasks: [], providers, provider: 'Claude' };
  assert.equal(autoForAll(value, [provider], batch, {}).groups[0].id, undefined);
  const prior = { ...scope, autoForAll: true as const, allowPackageInstalls: false };
  const kept = autoForAll(
    prior,
    [provider],
    { ...batch, previousEnvelope: prior, providers: providers.slice(0, 1) },
    {},
    undefined,
    true
  );
  assert.deepEqual(kept.scope.approvedProviders, [provider]);
  assert.equal(kept.scope.autoForAll, true);
  assert.equal(kept.scope.allowPackageInstalls, false);
  const missing = autoForAll(
    value,
    [provider],
    { ...batch, providers: providers.slice(0, 1), teamLogins: { codex: 'studio' } },
    {}
  );
  assert.equal(missing.groups[0].id, undefined);
  assert.deepEqual(missing.scope.approvedProviders, [provider]);
  const chosen = autoForAll(value, [provider], { ...batch, teamLogins: { codex: 'studio' } }, {});
  const fast = reviewEnvelope(chosen.scope, scope, [provider, ...providers], true);
  assert.deepEqual(fast.approvedProviders, [provider, { cli: 'codex', profileId: 'studio' }]);
  assert.deepEqual(fast.workerLogins, { codex: 'studio' });
  assert.deepEqual(fast.softBudget, value.softBudget);
  assert.equal(fast.allowLocalPreviews, false);
  assert.equal(fast.maxConcurrency, value.maxConcurrency);
  assert.equal(assignmentMode(fast, 'ask'), 'auto');
  assert.equal(assignmentMode(fast, 'plan'), 'plan');
  assert.equal(assignmentMode(fast, 'ask', false), 'ask');
  assert.equal(assignmentMode(scope, 'ask'), 'ask');
  assert.throws(
    () =>
      reviewEnvelope(
        { ...fast, workerLogins: { codex: 'work' } },
        scope,
        [provider, ...providers],
        true
      ),
    { code: 'permission_denied' }
  );
});
