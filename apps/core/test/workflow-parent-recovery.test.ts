import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { useThrowawayHome } from './home.ts';
useThrowawayHome('workflow-parent-recovery', { scan: true });

// Keep the real single-flight delivery queue. Capture its packets without
// starting a provider, and hold a busy parent until the review is complete.
const chats = await import('#lib/server/chats.ts');
const busy = new Set<string>();
let outcome = 'permission';
const sent: { parent: string; entries: string[] }[] = [];
mock.module('#lib/server/chats.ts', {
  exports: {
    ...chats,
    activeChats: () => Object.fromEntries([...busy].map((id) => [id, null])),
    waiting: (chat: string) => ({ thinking: busy.has(chat), queued: [] }),
    say: async (parent: string, _text: string, options: { onAccepted: (id: string) => void }) => {
      const line = crypto.randomUUID();
      options.onAccepted(line);
      const packet = coordinationPacket(parent, line);
      if (packet) sent.push({ parent, entries: packet.entries });
      if (outcome === 'throw') throw Error('provider unavailable');
      return {
        reply: {
          failed: outcome === 'failed',
          trail: {
            stopped: outcome === 'stopped',
            permissions: outcome === 'permission' ? ['files'] : []
          }
        }
      };
    }
  }
});
const { team, access, mem, db, provider, plan, parentTurn } = await import('./worker-fixture.ts');
const { revokeWorkerPermissions, workerPermissionsCurrent } =
  await import('#lib/server/live/worker-grants.ts');
const { workers } = await import('#lib/server/workflows/active.ts');
const { coordinationPacket, enqueueNotice, parentIdle, wakesIdle } =
  await import('#lib/server/workflows/wakeups.ts');
const { canRenewRunning, resume, settle } = await import('#lib/server/workflows/runner.ts');
const { WorkflowError } = await import('#lib/server/workflows/errors.ts');
const { receipt } = await import('#lib/server/workflows/receipt.ts');
await mem.setSetting('access', access);
await mem.setSetting('maxConcurrentWorkers', 0);
const renew = (id: string, version: number) => resume(id, version, '', undefined, undefined, true);

test('a parent requesting permission gets no extra reminder or replayed workers', async (t) => {
  const a = await team(t, ['completed', 'running']);
  busy.add(a.parent);
  revokeWorkerPermissions([a.parent]);
  const error = new WorkflowError('permission_denied');
  await settle(
    db,
    a.rows[1],
    { ...receipt(error.userMessage, { outcome: 'failed' }), error: error.toJSON() },
    'failed'
  );
  const before = await a.current(),
    tasks = await a.tasks();
  assert.equal(before.status, 'running');
  assert.ok(await canRenewRunning(db, a.id));
  assert.equal(await resume(a.id, before.version, ''), false);
  assert.equal(await renew(a.id, a.run.version), false);
  assert.equal(
    await resume(
      a.id,
      before.version,
      '',
      { task: a.rows[1].id, profile: provider.profileId },
      undefined,
      true
    ),
    false
  );
  assert.equal(
    await resume(
      a.id,
      before.version,
      '',
      undefined,
      { task: a.rows[1].id, chat: a.rows[1].child_chat_id!, text: 'yes' },
      true
    ),
    false
  );
  const tools = await import('#lib/server/workflows/tools.ts');
  const blocked = await tools.orchestration(await parentTurn(t, a.parent), 'check_workers', {
    runId: a.id
  });
  assert.ok(blocked.refused);
  const result = JSON.parse(blocked.notes[0]);
  assert.equal(result.reasonCode, 'access_review_required');
  assert.equal(result.code, 'permission_denied');
  assert.equal(blocked.waiting, undefined);
  const claims = await Promise.all([renew(a.id, before.version), renew(a.id, before.version)]);
  assert.equal(claims.filter(Boolean).length, 1);
  const after = await a.current();
  assert.equal(after.status, 'running');
  assert.equal(after.version, before.version + 1);
  assert.deepEqual(after.stages[0].envelope, {
    ...before.stages[0].envelope,
    version: plan.version + 1
  });
  for (const stage of after.stages)
    assert.ok(workerPermissionsCurrent(stage.permissions!, a.parent));
  assert.deepEqual(await a.tasks(), tasks);
  assert.equal(await renew(a.id, after.version), false);
  assert.equal(sent.length, 0);
  assert.ok(!wakesIdle());
  busy.delete(a.parent);
  parentIdle(a.parent);
  for (let n = 0; n < 200 && !wakesIdle(); n++) await delay(10);
  assert.ok(wakesIdle());
  assert.equal(sent.length, 1);
  assert.equal(sent[0].parent, a.parent);
  assert.equal(sent[0].entries.length, 1);
  const notice = JSON.parse(sent[0].entries[0]);
  assert.equal(notice.accessRenewed, true);
  assert.deepEqual(notice.resumedWorkers, []);
  assert.equal(notice.workers[1].error.code, 'permission_denied');
  const { orchestration } = await import('#lib/server/workflows/tools.ts');
  const turn = await parentTurn(t, a.parent);
  const status = await orchestration(turn, 'check_workers', { runId: a.id });
  assert.ok(!status.refused);
  assert.ok(JSON.stringify(status).includes(a.rows[1].id));
  assert.deepEqual(await a.tasks(), tasks);
});

test('a current grant, unfinished worker, live chat or in-flight worker prevents parent-only recovery', async (t) => {
  const a = await team(t, ['completed']);
  const task = a.rows[0],
    child = task.child_chat_id!;
  assert.equal(await renew(a.id, a.run.version), false);
  revokeWorkerPermissions([a.parent]);
  const refuse = async () => {
    assert.equal(await canRenewRunning(db, a.id), false);
    assert.equal(await renew(a.id, a.run.version), false);
  };
  busy.add(child);
  await refuse();
  busy.delete(child);
  workers.set(child, { task, run: a.run });
  await refuse();
  workers.delete(child);
  for (const state of ['running', 'queued', 'interrupted', 'paused_quota', 'waiting_user']) {
    await db.query('update workflow_tasks set status=$2 where id=$1', [task.id, state]);
    await refuse();
  }
  assert.equal((await a.current()).version, a.run.version);
});

test('a private sibling, revoked read access or changed project blocks renewal', async (t) => {
  const a = await team(t, ['failed', 'completed']);
  revokeWorkerPermissions([a.parent]);
  await db.query('update chats set title_private=true where id=$1', [a.rows[1].child_chat_id]);
  assert.equal(await renew(a.id, a.run.version), false);
  await db.query('update chats set title_private=false where id=$1', [a.rows[1].child_chat_id]);
  for (const change of [{ privateMode: true }, { liveReads: false }, { aiReadsText: false }]) {
    await mem.setSetting('access', { ...access, ...change });
    assert.equal(await renew(a.id, a.run.version), false);
  }
  await mem.setSetting('access', { ...access, liveWrites: true });
  const b = await team(t, ['failed'], undefined, {
    ...plan,
    posture: 'auto_worktree',
    project: { path: '/changed-project', baseBranch: 'main' }
  });
  revokeWorkerPermissions([b.parent]);
  assert.equal(await renew(b.id, b.run.version), false);
  assert.equal((await b.current()).version, b.run.version);
  assert.ok(wakesIdle());
});

test('the desktop review restores the original Auto scope only for the same trusted project', async (t) => {
  const { GET, POST } = await import('../src/routes/api/agents/+server.ts');
  const { projectFixture } = await import('./preset-fixture.ts');
  const { developerIdentity, folderKey } = await import('#lib/server/folder-defaults.ts');
  const path = projectFixture('Garden');
  const folder = crypto.randomUUID();
  await db.query("insert into chat_folders(id,name) values ($1,'Garden')", [folder]);
  await mem.setSetting('access', { ...access, liveWrites: true });
  const settings = {
    project: '~/Garden',
    isolated: true,
    developer: { scope: 'folder', identity: developerIdentity(folder, path), connections: [] }
  };
  await mem.setSetting(folderKey(folder), settings);
  const scope = {
    ...plan,
    posture: 'auto_worktree' as const,
    project: { path, baseBranch: 'HEAD' },
    allowLocalPreviews: true
  };
  const a = await team(t, ['completed', 'failed'], undefined, scope, folder);
  const details = async () => {
    const url = new URL('http://localhost/api/agents?details=' + a.rows[1].id);
    return (await GET({ url } as Parameters<typeof GET>[0])).json();
  };
  const review = async (renewAccess: unknown) => {
    const request = new Request('http://localhost/api/agents', {
      method: 'POST',
      body: JSON.stringify({
        action: 'decide',
        decision: 'resume',
        id: a.id,
        version: a.run.version,
        content: '',
        renewAccess
      })
    });
    return POST({ request } as Parameters<typeof POST>[0]);
  };
  assert.equal((await details()).renewal, undefined);
  revokeWorkerPermissions([folder]);
  assert.equal((await details()).renewal?.project, 'Garden');
  await assert.rejects(review('true'), { status: 409 });
  await mem.setSetting(folderKey(folder), { ...settings, developer: undefined });
  await assert.rejects(review(true), { status: 409 });
  await mem.setSetting(folderKey(folder), settings);
  assert.equal((await review(true)).status, 200);
  await assert.rejects(review(true), { status: 409 });
  assert.equal((await details()).renewal, undefined);
  assert.deepEqual((await a.current()).stages[0].envelope, {
    ...scope,
    version: scope.version + 1
  });
  assert.deepEqual(await a.tasks(), a.rows);
});

test('durable batches deduplicate, survive restart, respect chat acceptance and bound retry', async (t) => {
  const a = await team(t, ['running']);
  const { saveWake, claimWakes, finishWakes, recoverWakes } =
    await import('#lib/server/workflows/wake-store.ts');
  const save = (id: string) => db.transaction((tx) => saveWake(tx, a.parent, a.id, id, 'body', id));
  const id = crypto.randomUUID();
  assert.equal(await save(id), id);
  assert.equal(await save(id), undefined);
  const claim = async () => {
    const batch = await claimWakes(db, a.id, [id]);
    assert.ok(batch?.rows);
    return batch.nonce;
  };
  const nonce = await claim();
  assert.equal(await claimWakes(db, a.id, [id]), undefined);
  assert.ok((await recoverWakes(db)).some((r) => r.id === id));
  assert.equal(await claim(), nonce);
  await finishWakes(db, nonce, 'busy');
  for (let i = 0; i < 4; i++) {
    assert.equal(await claim(), nonce);
    assert.equal(await finishWakes(db, nonce, 'retry'), i < 3);
    if (i < 3) assert.ok((await claimWakes(db, a.id, [id]))?.delay);
    await db.query('update wake_events set due=now() where id=$1', [id]);
  }
  assert.equal(
    (await db.query('select status from wake_events where id=$1', [id])).rows[0].status,
    'dead_letter'
  );
  const other = crypto.randomUUID();
  await save(other);
  const batch = await claimWakes(db, a.id, [other]);
  await db.query(
    "insert into chat_messages(id,chat_id,role,text,trail) values($1,$2,'you','update',$3)",
    [crypto.randomUUID(), a.parent, JSON.stringify({ teamNonce: batch?.nonce })]
  );
  assert.ok(!(await recoverWakes(db)).some((r) => r.id === other));
  assert.equal(await claimWakes(db, a.id, [other]), undefined);
});

test('dependency events wait for the join and honor usable failed snapshots', async (t) => {
  const a = await team(t, ['completed', 'running', 'queued']);
  const { dependencyUpdates } = await import('#lib/server/workflows/runner.ts');
  const [first, second, last] = a.rows;
  const stage = a.run.stages.find((s) => s.id === last.stage_id)!;
  stage.dependsOn = [first.stage_id, second.stage_id];
  const updates = () => dependencyUpdates(a.run, second, a.rows);
  assert.deepEqual(updates(), []);
  second.status = 'failed';
  assert.deepEqual(updates()[0]?.blockedBy, [second.id]);
  stage.fromWorkerId = second.id;
  second.workspace.snapshot = { commit: 'abc' } as NonNullable<typeof second.workspace.snapshot>;
  assert.equal(updates()[0]?.kind, 'dependency_ready');
  second.status = 'cancelled';
  assert.equal(updates()[0]?.kind, 'dependency_blocked');
});

const idle = async () => {
  for (let n = 0; n < 300 && !wakesIdle(); n++) await delay(10);
  assert.ok(wakesIdle());
};

test('a blocked parent wake leaves unfinished assignments running', async (t) => {
  const a = await team(t, ['completed', 'running']);
  await mem.setSetting('access', { ...access, privateMode: true });
  try {
    enqueueNotice(a.parent, a.id, a.rows[0].id, 'Garden checked.', 0);
    await idle();
    assert.equal((await a.current()).status, 'running');
    assert.ok(!sent.some((packet) => packet.parent === a.parent));
  } finally {
    await mem.setSetting('access', access);
  }
});

for (const failure of [
  'failed',
  'stopped',
  'throw',
  'privateMode',
  'liveReads',
  'aiReadsText',
  'expired'
]) {
  test('parent wake recovery preserves completed receipts (' + failure + ')', async (t) => {
    const a = await team(t, ['completed']);
    const task = a.rows[0];
    await db.query('update workflow_tasks set receipt=$2 where id=$1', [
      task.id,
      JSON.stringify(receipt('Garden checked.'))
    ]);
    const blocked = ['privateMode', 'liveReads', 'aiReadsText'].includes(failure);
    const expired = failure === 'expired';
    if (blocked)
      await mem.setSetting('access', { ...access, [failure]: failure === 'privateMode' });
    if (expired) revokeWorkerPermissions([a.parent]);
    outcome = failure;
    t.after(() => {
      outcome = 'success';
    });
    enqueueNotice(a.parent, a.id, task.id, 'Garden checked.', 0);
    await idle();
    if (blocked) await mem.setSetting('access', access);
    const paused = await a.current();
    if (failure === 'stopped') {
      assert.equal(paused.status, 'running');
      assert.equal(sent.filter((p) => p.parent === a.parent).length, 1);
      assert.equal((await a.tasks())[0].receipt?.summary, 'Garden checked.');
      assert.deepEqual(
        (await db.query('select status from wake_events where run_id=$1', [a.id])).rows,
        [{ status: 'cancelled' }]
      );
      return;
    }
    assert.equal(paused.status, 'interrupted');
    outcome = 'success';
    assert.ok(expired ? await renew(a.id, paused.version) : await resume(a.id, paused.version, ''));
    await idle();
    // The mock answers but never signs off, even on the reminder.
    assert.equal((await a.current()).status, 'interrupted');
    const packets = sent.filter((packet) => packet.parent === a.parent);
    assert.equal(packets.length, blocked || expired ? 2 : 3);
    assert.equal(JSON.parse(packets.at(-2)!.entries[0]).workers[0].summary, 'Garden checked.');
    assert.deepEqual(packets.at(-1)!.entries, ['All assignments have settled.']);
    assert.equal((await a.tasks())[0].stage_attempt, 1);
  });
}
