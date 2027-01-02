import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('workflow-provider-recovery', { scan: true, closeMemory: true });
process.env.UULI_APP = '1';
process.env.VITE_UULI_DESKTOP_DEV = 'daily';
const { parentTurn, team, mem, db, access, plan, provider, agent } =
  await import('./worker-fixture.ts');
const { orchestration } = await import('#lib/server/workflows/tools.ts');
const { closeTurn } = await import('#lib/server/live/turn.ts');
const { permitAsks } = await import('#lib/server/ai/permits.ts');
const { answerHandoff, restoreHandoffs } = await import('#lib/server/workflows/proposals.ts');
const { trackRequest } = await import('#lib/server/ai/health.ts');
const { idOf } = await import('#lib/server/chat-models.ts');
const home = process.env.UULI_SCAN_HOME!;
const other = { cli: 'codex' as const, profileDir: join(home, '.codex') };
mkdirSync(other.profileDir);
writeFileSync(join(other.profileDir, 'config.toml'), '');
writeFileSync(
  join(other.profileDir, 'models_cache.json'),
  JSON.stringify({
    models: [
      {
        slug: 'gpt-5.4',
        visibility: 'list',
        default_reasoning_level: 'low',
        supported_reasoning_levels: [
          { effort: 'low' },
          { effort: 'high' },
          { effort: 'persistent' }
        ]
      }
    ]
  })
);
writeFileSync(join(home, 'bin', 'codex'), '', { mode: 0o700 });
const old = { cli: other.cli, profileId: idOf(other) };
await mem.setSetting('access', access);
await mem.setSetting('dev-ai:codex:' + other.profileDir, true);
await mem.setSetting('maxConcurrentWorkers', 0);
const assignment = {
  task: 'Review the orchard.',
  worktree: 'none',
  who: { name: 'Alex', role: 'Designer' }
};
const info = (result: Awaited<ReturnType<typeof orchestration>>) => {
  assert.ok(!result.refused, JSON.stringify(result));
  return JSON.parse(result.lines[0].passage!.passage);
};

const { commitProposal } = await import('#lib/server/workflows/proposals.ts');
test('a pending launch can be checked by its assigned IDs without a grant or worker', async (t) => {
  const { createChat } = await import('#lib/server/chats.ts');
  const turn = await parentTurn(t, (await createChat({})).id);
  const { runId, workerId } = info(await orchestration(turn, 'spawn_worker', assignment));
  const state = info(await orchestration(turn, 'check_workers', { runId, workerIds: [workerId] }));
  assert.equal(state.workers[0].status, 'awaiting_approval');
  assert.equal(state.envelope, undefined);
  if (turn.handoffProposal) await commitProposal(turn.handoffProposal);
  closeTurn(turn);
  const [card] = permitAsks();
  assert.equal(await answerHandoff(card.id, card.code, false), 'declined');
});

test('an explicit Claude wire ID reaches the approval card without opening it to other choices', async (t) => {
  const { createChat } = await import('#lib/server/chats.ts');
  const { workerPick, offered } = await import('#lib/permits/run-access.ts');
  const turn = await parentTurn(t, (await createChat({})).id);
  const model = 'claude-opus-5-6';
  info(
    await orchestration(turn, 'spawn_worker', {
      ...assignment,
      who: { provider: 'claude', model, reasoning: 'high' }
    })
  );
  if (turn.handoffProposal) await commitProposal(turn.handoffProposal);
  closeTurn(turn);
  const [card] = permitAsks();
  const batch = card.chats!;
  const pick = workerPick(batch, batch.tasks[0], 'claude');
  assert.equal(pick.model, model);
  assert.equal(pick.effort, 'high');
  assert.ok(offered(batch.workerProfiles!, pick));
  assert.equal(offered(batch.workerProfiles!, { ...pick, model: 'claude-other' }), false);
  assert.equal(await answerHandoff(card.id, card.code, false), 'declined');
});

test('a new profile and a covered teammate arrive as one stable review', async (t) => {
  const a = await team(t, ['running'], undefined, { ...plan, approvedProviders: [provider] });
  const turn = await parentTurn(t, a.parent);
  const art = { ...assignment, who: { name: 'Art', role: 'Designer', provider: other.cli } };
  assert.equal(info(await orchestration(turn, 'spawn_worker', art)).status, 'awaiting_approval');
  await restoreHandoffs();
  assert.equal(permitAsks().length, 0);
  const leo = { ...assignment, who: 'builtin-architect' };
  assert.equal(info(await orchestration(turn, 'spawn_worker', leo)).status, 'awaiting_approval');
  assert.equal(permitAsks().length, 0);
  assert.equal((await a.tasks()).length, 1);
  if (turn.handoffProposal) await commitProposal(turn.handoffProposal);
  closeTurn(turn);
  const [card] = permitAsks();
  assert.deepEqual(
    card.chats!.tasks.map((task) => task.cli),
    [other.cli, agent.cli]
  );
  assert.deepEqual(card.chats!.previousEnvelope!.approvedProviders, [provider]);
  assert.deepEqual(card.chats!.envelope!.approvedProviders, [provider, old]);
  // A later provider turn may use the same source message, but cannot edit an open review.
  const later = await parentTurn(t, a.parent);
  later.list!.line = turn.list!.line;
  assert.equal((await orchestration(later, 'spawn_worker', leo)).refused, true);
  if (later.handoffProposal) await commitProposal(later.handoffProposal);
  closeTurn(later);
  await restoreHandoffs();
  assert.deepEqual(permitAsks(), [card]);
  assert.equal(await answerHandoff(card.id, card.code, false), 'declined');
  assert.equal((await a.tasks()).length, 1);
});

test('a broken login cannot strand the parent, an existing role or a new specialist', async (t) => {
  const a = await team(t, ['failed'], undefined, { ...plan, approvedProviders: [old] });
  const turn = await parentTurn(t, a.parent);
  await db.query(
    "insert into agents(id,name,slug,role,scope,icon,summary,instructions,target) values('helper','Fern','helper','custom','global','layers','Builder','Keep the paths clear.',$1)",
    [JSON.stringify({ ...old, mode: 'plan', model: 'old-choice' })]
  );
  await db.query('update workflow_tasks set target=$1 where id=$2', [
    JSON.stringify({ ...old, mode: 'plan' }),
    a.rows[0].id
  ]);
  trackRequest(other)({ ok: false, why: 'sign-in' });
  t.after(() => trackRequest(other)({ ok: true }));
  const retry = await orchestration(turn, 'message_worker', {
    workerId: a.rows[0].id,
    message: 'Try again'
  });
  assert.equal(retry.refused, true);
  assert.match(JSON.stringify(retry), /provider_unavailable/);
  assert.equal((await a.tasks())[0].status, 'failed');
  const first = info(await orchestration(turn, 'spawn_worker', assignment));
  const next = info(
    await orchestration(turn, 'spawn_worker', {
      ...assignment,
      who: '@Fern',
      task: 'Build the path.'
    })
  );
  assert.equal(next.runId, a.id);
  const state = info(await orchestration(turn, 'check_workers', { runId: a.id }));
  assert.deepEqual(
    state.workers.map((w: { status: string }) => w.status),
    ['failed', 'awaiting_approval', 'awaiting_approval']
  );
  if (turn.handoffProposal) await commitProposal(turn.handoffProposal);
  closeTurn(turn);
  const [card] = permitAsks();
  const envelope = card.chats!.envelope!;
  assert.deepEqual(envelope.approvedProviders, [provider]);
  assert.equal(
    await answerHandoff(card.id, card.code, true, { selected: [0, 1], envelope }),
    'started'
  );
  const tasks = await a.tasks();
  assert.equal(tasks.length, 3);
  assert.equal(tasks.find((w) => w.id === first.workerId)?.target.profileId, provider.profileId);
  const saved = tasks.find((w) => w.id === next.workerId)!;
  assert.equal(saved.agent_id, 'helper');
  assert.equal(saved.target.profileId, provider.profileId);
  assert.equal(saved.target.model, undefined);
  assert.equal(
    (await db.query("select target->>'profileId' as id from agents where id='helper'")).rows[0].id,
    old.profileId
  );
  assert.deepEqual((await a.current()).stages[0].envelope?.approvedProviders, [provider]);
});

test('review drops a previous login lost while open, never a requested or unoffered profile', async (t) => {
  const a = await team(t, ['failed'], undefined, { ...plan, approvedProviders: [old] });
  const turn = await parentTurn(t, a.parent);
  info(await orchestration(turn, 'spawn_worker', assignment));
  if (turn.handoffProposal) await commitProposal(turn.handoffProposal);
  closeTurn(turn);
  const [card] = permitAsks();
  const envelope = card.chats!.envelope!;
  assert.deepEqual(envelope.approvedProviders, [old, provider]);
  const approve = (approvedProviders = envelope.approvedProviders) =>
    answerHandoff(card.id, card.code, true, {
      selected: [0],
      envelope: { ...envelope, approvedProviders }
    });
  trackRequest(other)({ ok: false, why: 'sign-in' });
  t.after(() => trackRequest(other)({ ok: true }));
  assert.equal(await approve([provider, { ...old, profileId: 'unknown' }]), 'stale');
  trackRequest(agent)({ ok: false, why: 'sign-in' });
  try {
    assert.equal(await approve(), 'stale');
  } finally {
    trackRequest(agent)({ ok: true });
  }
  assert.equal((await a.tasks()).length, 1);
  assert.equal(await approve(), 'started');
  assert.deepEqual((await a.current()).stages[0].envelope?.approvedProviders, [provider]);
});

test('older worker receipts use only a matching failed turn from that attempt for recovery', async (t) => {
  const a = await team(t, ['failed']);
  const [worker] = a.rows;
  const { GET } = await import('../src/routes/api/agents/+server.ts');
  const url = new URL('http://localhost/api/agents?details=' + worker.id);
  const details = async () =>
    (await (await GET({ url } as Parameters<typeof GET>[0])).json()).steps[0];
  await db.query(
    "update workflow_tasks set started_at=now()-interval '5 seconds',finished_at=now(),receipt=$2 where id=$1",
    [worker.id, JSON.stringify({ summary: 'Generic failure', error: { code: 'provider_failed' } })]
  );
  await db.query(
    "insert into chat_messages(id,chat_id,role,text,failed,trail,created_at) values('failed-turn',$1,'uuli','Private error',true,$2,now()-interval '1 minute')",
    [worker.child_chat_id, JSON.stringify({ signIn: { cli: agent.cli } })]
  );
  assert.equal((await details()).errorCode, 'provider_failed');
  await db.query(
    "update chat_messages set created_at=(select finished_at from workflow_tasks where id=$1) where id='failed-turn'",
    [worker.id]
  );
  const step = await details();
  assert.equal(step.errorCode, 'provider_unavailable');
  assert.match(step.summary, /Claude couldn’t sign in/);
  assert.equal((await a.tasks())[0].receipt?.error?.code, 'provider_unavailable');
  assert.doesNotMatch(JSON.stringify(step), /Private error|legacySignIn/);
});

test('an explicit replacement unblocks only its queued dependents and cannot create a cycle', async (t) => {
  const { runnable } = await import('#lib/server/workflows/runner.ts');
  const a = await team(t, ['failed', 'completed', 'queued', 'queued', 'completed', 'queued']);
  const [failed, other, first, second, done, later] = a.run.stages;
  first.dependsOn = [failed.id, other.id];
  second.dependsOn = [failed.id];
  done.dependsOn = [failed.id];
  later.dependsOn = [first.id];
  await db.query('update workflow_runs set stages=$2 where id=$1', [
    a.id,
    JSON.stringify(a.run.stages)
  ]);
  const turn = await parentTurn(t, a.parent);
  const replace = { ...assignment, replacesWorkerId: failed.id };
  const spawn = (input: unknown) => orchestration(turn, 'spawn_worker', input);
  assert.ok((await spawn({ ...replace, afterWorkerIds: [later.id] })).refused);
  assert.ok((await spawn({ ...replace, afterWorkerIds: [failed.id] })).refused);
  assert.ok((await spawn({ ...replace, replacesWorkerId: other.id })).refused);
  assert.ok((await spawn({ ...replace, replacesWorkerId: 'another-run' })).refused);
  assert.equal((await a.tasks()).length, 6);
  info(await spawn(assignment));
  assert.deepEqual((await a.current()).stages[2].dependsOn, [failed.id, other.id]);
  const { workerId } = info(await spawn(replace));
  const run = await a.current();
  assert.deepEqual(run.stages[2].dependsOn, [workerId, other.id]);
  assert.deepEqual(run.stages[3].dependsOn, [workerId]);
  assert.deepEqual(run.stages[4].dependsOn, [failed.id]);
  assert.deepEqual(run.stages[5].dependsOn, [first.id]);
  assert.ok((await spawn(replace)).refused);
  const peers = await a.tasks();
  assert.equal(peers[0].status, 'failed');
  assert.equal(runnable(run, peers[2], peers), false);
  peers.find((p) => p.id === workerId)!.status = 'completed';
  assert.equal(runnable(run, peers[2], peers), true);
  assert.equal(runnable(run, peers[3], peers), true);
});

test('a replacement cannot take over an integration or depend on a blocked merge', async (t) => {
  const a = await team(t, ['failed', 'failed', 'queued', 'queued']);
  const [failed, oldMerge, pendingMerge, review] = a.run.stages;
  oldMerge.mergeIds = [failed.id];
  pendingMerge.mergeIds = [failed.id];
  pendingMerge.dependsOn = [failed.id];
  review.dependsOn = [pendingMerge.id];
  await db.query('update workflow_runs set stages=$2 where id=$1', [
    a.id,
    JSON.stringify(a.run.stages)
  ]);
  const turn = await parentTurn(t, a.parent);
  const replace = (replacesWorkerId: string, afterWorkerIds: string[] = []) =>
    orchestration(turn, 'spawn_worker', { ...assignment, replacesWorkerId, afterWorkerIds });
  assert.ok((await replace(oldMerge.id)).refused);
  assert.ok((await replace(failed.id, [review.id])).refused);
  assert.equal((await a.tasks()).length, 4);
  assert.deepEqual((await a.current()).stages[2].dependsOn, [failed.id]);
});

test('a shared review changes owner only before it has a checkout', async (t) => {
  const { insertWorker, publish } = await import('#lib/server/workflows/runner.ts');
  const { step } = await import('./worker-fixture.ts');
  const { locked } = await import('#lib/server/workflows/store-types.ts');
  const scope = {
    ...plan,
    posture: 'ask' as const,
    project: { path: '/orchard', baseBranch: 'main' }
  };
  const a = await team(t, ['failed', 'queued'], undefined, scope);
  const [failed, review] = a.run.stages;
  review.dependsOn = [failed.id];
  review.sharedWithWorkerId = failed.id;
  review.workspace = { mode: 'shared_worktree', fromStageId: failed.id };
  await db.query('update workflow_runs set stages=$2 where id=$1', [
    a.id,
    JSON.stringify(a.run.stages)
  ]);
  const workspace = (checkout?: string) =>
    db.query('update workflow_tasks set workspace=$2 where id=$1', [
      review.id,
      JSON.stringify({ ...review.workspace, checkout })
    ]);
  const replacement = step(a.parent, scope);
  replacement.replacesWorkerId = failed.id;
  replacement.workers[0].target.mode = 'ask';
  const add = () =>
    db.transaction(async (tx) => {
      const run = (await locked(tx, a.id))!;
      await insertWorker(tx, run, replacement);
      await publish(tx, run);
    });
  await workspace('/orchard/existing');
  await assert.rejects(add(), { code: 'worker_busy' });
  assert.equal((await a.current()).stages[1].sharedWithWorkerId, failed.id);
  await workspace();
  await add();
  const updated = (await a.current()).stages[1];
  assert.equal(updated.sharedWithWorkerId, replacement.id);
  assert.equal(updated.workspace.fromStageId, replacement.id);
  assert.equal((await a.tasks())[1].workspace.fromStageId, replacement.id);
});

test('the parent can explicitly retain a role on a different provider without editing the saved profile', async (t) => {
  const a = await team(t, ['failed', 'queued'], undefined, { ...plan, approvedProviders: [old] });
  const [failed, review] = a.run.stages;
  review.dependsOn = [failed.id];
  await db.query('update workflow_runs set stages=$2 where id=$1', [
    a.id,
    JSON.stringify(a.run.stages)
  ]);
  const turn = await parentTurn(t, a.parent);
  await db.query(
    "insert into agents(id,name,slug,role,scope,icon,summary,instructions,target) values('editor','Mai','editor','custom','global','layers','Editor','Review the words.',$1)",
    [JSON.stringify({ ...old, mode: 'plan' })]
  );
  const replacement = { ...assignment, who: { agentId: 'editor', provider: agent.cli } };
  const result = info(
    await orchestration(turn, 'spawn_worker', { ...replacement, replacesWorkerId: failed.id })
  );
  assert.deepEqual((await a.current()).stages[1].dependsOn, [failed.id]);
  assert.equal(result.status, 'awaiting_approval');
  if (turn.handoffProposal) await commitProposal(turn.handoffProposal);
  closeTurn(turn);
  const [card] = permitAsks();
  assert.equal(card.chats?.tasks[0].cli, agent.cli);
  assert.equal(card.chats?.specialists?.[0].label, 'Mai');
  assert.equal(
    await answerHandoff(card.id, card.code, true, {
      selected: [0],
      envelope: card.chats!.envelope
    }),
    'started'
  );
  assert.deepEqual((await a.current()).stages[1].dependsOn, [result.workerId]);
  const followUp = await parentTurn(t, a.parent);
  assert.equal(info(await orchestration(followUp, 'spawn_worker', replacement)).status, 'queued');
  assert.equal(permitAsks().length, 0);
  const attempts = (await a.tasks()).filter((row) => row.agent_id === 'editor');
  assert.equal(attempts.length, 2);
  assert.ok(attempts.every((row) => row.target.profileId === provider.profileId));
  assert.equal(
    (await db.query("select target->>'profileId' as id from agents where id='editor'")).rows[0].id,
    old.profileId
  );
});

test('preapproving a specific login for a later provider covers its first unnamed assignment', async (t) => {
  const { createChat } = await import('#lib/server/chats.ts');
  const profileDir = join(home, '.claude-later');
  mkdirSync(profileDir);
  writeFileSync(join(profileDir, 'settings.json'), '{}');
  const laterProfile = { cli: agent.cli, profileId: idOf({ cli: agent.cli, profileDir }) };
  await mem.setSetting('dev-ai:claude:' + profileDir, true);
  t.after(() => mem.setSetting('dev-ai:claude:' + profileDir, false));
  for (const ambiguous of [false, true]) {
    const { id } = await createChat({});
    const turn = await parentTurn(t, id);
    const { runId, workerId } = info(
      await orchestration(turn, 'spawn_worker', {
        ...assignment,
        who: { provider: other.cli }
      })
    );
    if (turn.handoffProposal) await commitProposal(turn.handoffProposal);
    closeTurn(turn);
    const [card] = permitAsks();
    const envelope = card.chats!.envelope!;
    assert.deepEqual(envelope.approvedProviders, [old]);
    assert.equal(
      await answerHandoff(card.id, card.code, true, {
        selected: [0],
        envelope: {
          ...envelope,
          maxConcurrency: 1,
          approvedProviders: [old, laterProfile, ...(ambiguous ? [provider] : [])]
        }
      }),
      'started'
    );
    const later = await parentTurn(t, id);
    const result = info(
      await orchestration(later, 'spawn_worker', {
        ...assignment,
        runId,
        who: { provider: 'claude' },
        afterWorkerIds: [workerId]
      })
    );
    if (later.handoffProposal) await commitProposal(later.handoffProposal);
    closeTurn(later);
    if (ambiguous) {
      assert.equal(result.status, 'awaiting_approval');
      const [review] = permitAsks();
      assert.equal(await answerHandoff(review.id, review.code, false), 'declined');
    } else {
      assert.equal(result.status, 'queued');
      assert.deepEqual(permitAsks(), []);
      const { rows } = await db.query<{ login: string }>(
        "select target->>'profileId' as login from workflow_tasks where run_id=$1 and id=$2",
        [runId, result.workerId]
      );
      assert.equal(rows[0].login, laterProfile.profileId);
    }
  }
});

test('an unnamed assignment uses the reviewed Claude login, including later steps', async (t) => {
  const { createChat } = await import('#lib/server/chats.ts');
  const { requiredProfiles } = await import('#lib/permits/run-access.ts');
  const profileDir = join(home, '.claude-studio');
  mkdirSync(profileDir);
  writeFileSync(join(profileDir, 'settings.json'), '{}');
  const studio = { cli: agent.cli, profileDir };
  const second = { cli: agent.cli, profileId: idOf(studio) };
  await mem.setSetting('dev-ai:claude:' + profileDir, true);
  t.after(() => mem.setSetting('dev-ai:claude:' + profileDir, false));
  const { id } = await createChat({});
  const turn = await parentTurn(t, id);
  const request = { ...assignment, who: { provider: 'claude' } };
  const { runId } = info(await orchestration(turn, 'spawn_worker', request));
  if (turn.handoffProposal) await commitProposal(turn.handoffProposal);
  closeTurn(turn);
  const [card] = permitAsks();
  const batch = card.chats!;
  assert.deepEqual(
    batch.tasks[0].profileChoices?.map((p) => p.profileId),
    [provider.profileId, second.profileId]
  );
  const { createFolder } = await import('#lib/server/chat-folders.ts');
  const { saveDefaults, folderDefaults } = await import('#lib/server/folder-defaults.ts');
  const folder = (await createFolder('Studio work'))!.id;
  const teamLogins = { claude: second.profileId };
  await assert.rejects(saveDefaults(folder, { teamLogins: { codex: second.profileId } }), {
    status: 400
  });
  const model = batch
    .workerProfiles!.find((p) => p.profileId === second.profileId)!
    .models.find((m) => m.efforts.length > 1)!;
  const teamModels = {
    claude: { model: model.id, effort: model.efforts.find((e) => e !== model.defaultEffort)! }
  };
  await assert.rejects(
    saveDefaults(folder, {
      teamLogins,
      teamModels: { claude: { model: model.id, effort: 'persistent' } }
    }),
    { status: 400 }
  );
  await saveDefaults(folder, { teamLogins, teamModels, choice: { profile: provider.profileId } });
  assert.deepEqual((await folderDefaults(folder)).teamModels, teamModels);
  assert.deepEqual((await folderDefaults(folder)).teamLogins, teamLogins);
  const folderChat = await createChat({ folder });
  const withDefault = await parentTurn(t, folderChat.id);
  info(await orchestration(withDefault, 'spawn_worker', { ...request, who: {} }));
  if (withDefault.handoffProposal) await commitProposal(withDefault.handoffProposal);
  closeTurn(withDefault);
  const saved = permitAsks().find((a) => a.chat === folderChat.id)!;
  assert.deepEqual(saved.chats!.teamLogins, teamLogins);
  assert.equal(saved.chats!.tasks[0].reviewedProfile, second.profileId);
  assert.deepEqual(saved.chats!.tasks[0].workerChoice, teamModels.claude);
  assert.equal(saved.chats!.tasks[0].profileId, second.profileId);
  const alternate = saved.chats!.workerProfiles!.find((p) => p.cli === 'codex')!;
  const chosen = alternate.models.find((m) => m.efforts.length > 1)!;
  const target = {
    ...old,
    model: chosen.id,
    effort: chosen.efforts.find((e) => e !== chosen.defaultEffort)!
  };
  const scope = {
    ...saved.chats!.envelope!,
    maxConcurrency: 1,
    approvedProviders: requiredProfiles(saved.chats!, undefined, [target])
  };
  assert.deepEqual(scope.approvedProviders, [old]);
  const submit = (patch: object, envelope = scope) =>
    answerHandoff(saved.id, saved.code, true, {
      selected: [0],
      taskTargets: [{ ...target, ...patch }],
      envelope
    });
  assert.equal(await submit({ profileId: second.profileId }), false);
  assert.equal(await submit({ model: 'unknown' }), false);
  assert.equal(await submit({ effort: 'unsupported' }), false);
  assert.equal(await submit({ effort: 'persistent' }), false);
  assert.equal(await submit({ mode: 'auto' }), false);
  assert.equal(await submit({}, { ...saved.chats!.envelope!, maxConcurrency: 1 }), 'stale');
  trackRequest(other)({ ok: false, why: 'sign-in' });
  try {
    assert.equal(await submit({}), 'stale');
  } finally {
    trackRequest(other)({ ok: true });
  }
  assert.equal(await submit({}), 'started');
  const actual = await db.query<{ target: object }>(
    `select t.target from workflow_tasks t join workflow_runs r on r.id=t.run_id where r.parent_chat_id=$1`,
    [folderChat.id]
  );
  assert.deepEqual(actual.rows[0].target, { ...target, mode: 'plan' });
  const taskProfiles = [second.profileId];
  const approvedProviders = requiredProfiles(batch, taskProfiles);
  assert.deepEqual(approvedProviders, [second]);
  const selection = {
    selected: [0],
    taskProfiles,
    envelope: { ...batch.envelope!, maxConcurrency: 1, approvedProviders }
  };
  const approve = (change: object = {}) =>
    answerHandoff(card.id, card.code, true, { ...selection, ...change });
  assert.equal(await approve({ taskProfiles: [old.profileId] }), false);
  assert.equal(batch.tasks[0].reviewedProfile, undefined);
  assert.equal(await approve({ taskProfiles: undefined }), false);
  assert.equal(await approve({ taskProfiles: [] }), false);
  assert.equal(await approve({ envelope: batch.envelope }), 'stale');
  trackRequest(studio)({ ok: false, why: 'sign-in' });
  try {
    assert.equal(await approve(), 'stale');
  } finally {
    trackRequest(studio)({ ok: true });
  }
  assert.equal(await approve(), 'started');
  const later = await parentTurn(t, id);
  const result = info(
    await orchestration(later, 'spawn_worker', { ...request, runId, task: 'Check the layout.' })
  );
  assert.equal(result.status, 'queued');
  closeTurn(later);
  const tasks = await db.query<{ target: { profileId: string } }>(
    'select target from workflow_tasks where run_id=$1',
    [runId]
  );
  assert.equal(tasks.rows.length, 2);
  assert.ok(tasks.rows.every((w) => w.target.profileId === second.profileId));

  const mixed = await parentTurn(t, (await createChat({})).id);
  info(await orchestration(mixed, 'spawn_worker', request));
  info(await orchestration(mixed, 'spawn_worker', { ...request, who: 'builtin-architect' }));
  if (mixed.handoffProposal) await commitProposal(mixed.handoffProposal);
  closeTurn(mixed);
  const [review] = permitAsks();
  assert.equal(review.chats!.tasks[0].profileChoices?.length, 2);
  assert.equal(review.chats!.tasks[1].profileChoices, undefined);
  assert.equal(review.chats!.tasks[1].workerChoice, undefined);
  assert.equal(
    await answerHandoff(review.id, review.code, true, {
      selected: [0, 1],
      taskTargets: [target, target],
      envelope: review.chats!.envelope
    }),
    false
  );
  assert.deepEqual(requiredProfiles(review.chats!, [second.profileId, provider.profileId]), [
    second,
    provider
  ]);
  assert.equal(
    await answerHandoff(review.id, review.code, true, {
      ...selection,
      selected: [0, 1],
      taskProfiles: [second.profileId, second.profileId]
    }),
    false
  );
  assert.equal(await answerHandoff(review.id, review.code, false), 'declined');
});
