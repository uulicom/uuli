import '../../../packages/platform/test/mac-fixtures.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Action } from '@uuli/remote-protocol';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('phone-team', { scan: true, tmp: true });
const { memory } = await import('@uuli/memory');
const { desktopBridge } = await import('#lib/server/remote/bridge.ts');
const { markPrivate } = await import('#lib/server/chat-privacy.ts');

test('phone activity follows a team, including repeat attempts and messages, only while every chat is visible', async (t) => {
  const mem = await memory();
  await mem.setSetting('access', { sources: {}, folders: [], privateMode: false });
  const { db } = mem;
  const parent = crypto.randomUUID(),
    child = crypto.randomUUID(),
    runId = crypto.randomUUID();
  await db.exec(`insert into chats(id,title) values('${parent}','Garden');
    insert into chats(id,title,context) values('${child}','Design','handoff:${parent}');
    insert into workflow_runs(id,parent_chat_id,title,status,stages)
      values('${runId}','${parent}','Map the garden','running','[{"id":"map","name":"Map","goal":"hidden instructions"},{"id":"check","name":"Review"}]');
    insert into workflow_tasks(id,run_id,stage_id,child_chat_id,stage_attempt,agent_id,title,brief,target,workspace,status,receipt)
      values('first','${runId}','map','${child}',1,'builtin-builder','Map','hidden brief','{"profileId":"hidden profile"}','{}','completed','{"summary":"Drew the paths","changedFiles":[{"path":"hidden path"}]}'),
            ('second','${runId}','map','${child}',2,'builtin-builder','Rework','Fix','{}','{}','running',null);
    insert into workflow_events(id,run_id,kind,payload) values('private','${runId}','proposal','{"text":"hidden proposal"}');`);
  const peer = {
    deviceId: crypto.randomUUID(),
    label: 'Pocket',
    identityPubKey: 'fixture',
    dhPubKey: 'fixture'
  };
  const bridge = desktopBridge(
    () => true,
    async () => {}
  );
  t.after(() => bridge.close());
  const ask = (action: Action) => bridge.action(action, [], () => {}, peer);
  const list = await ask({ type: 'workflows.status' });
  assert.equal(list.runs?.[0].runId, runId);
  assert.equal(list.runs?.[0].chatId, child);
  assert.deepEqual(await ask({ type: 'workflows.status', known: list.runsRevision }), {
    runsRevision: list.runsRevision
  });
  for (const chatId of [parent, child])
    assert.equal((await ask({ type: 'chats.read', chatId })).teamRunId, runId);
  const read = { type: 'workflows.team', runId } as const;
  const initial = await ask(read);
  assert.deepEqual(
    initial.team?.steps.map((s) => s.attempt),
    [1, 2]
  );
  assert.equal(initial.team?.steps[0].files, 1);
  assert.equal(initial.team?.steps[0].summary, 'Drew the paths');
  assert.deepEqual(initial.team?.messages, []);
  const known = initial.teamRevision;
  assert.ok(known);
  assert.deepEqual(await ask({ ...read, known }), { teamRevision: known });
  await db.query(
    `insert into workflow_events(id,run_id,kind,payload) values('note',$1,'team_message','{"from":"map","to":"check","text":"Ready to review","extra":"hidden"}')`,
    [runId]
  );
  const changed = await ask({ ...read, known });
  assert.equal(changed.team?.messages[0].text, 'Ready to review');
  assert.equal(changed.team?.messages[0].from, 'Map');
  assert.equal(changed.team?.messages[0].to, 'Review');
  assert.doesNotMatch(JSON.stringify([list, changed]), /hidden/);
  await db.query(
    `insert into workflow_events(id,run_id,kind,payload)
 select n::text,$1,'team_message',jsonb_build_object('from','map','to','check','text',repeat('🍃',1900)) from generate_series(1,120) n`,
    [runId]
  );
  const long = await ask(read);
  assert.equal(long.team?.partial, true);
  assert.ok(Buffer.byteLength(JSON.stringify(long)) < 112 * 1024);
  await markPrivate(child, true);
  assert.deepEqual(await ask({ ...read, known }), {});
  assert.deepEqual((await ask({ type: 'workflows.status' })).runs, []);
  assert.equal((await ask({ type: 'chats.read', chatId: parent })).teamRunId, undefined);
  await markPrivate(child, false);
  await db.query('update chats set context=null where id=$1', [child]);
  assert.deepEqual(await ask(read), {});
  await db.query('update chats set context=$1,archived_at=now() where id=$2', [
    'handoff:' + parent,
    child
  ]);
  assert.deepEqual(await ask(read), {});
  await assert.rejects(ask({ ...read, runId: 'bad' }));
});

test('a pending approval follows the worker that asked, and losing a sibling hides the whole team', async (t) => {
  const { db } = await memory();
  const { teamActivity, relatedTeam } = await import('#lib/server/remote/team.ts');
  const { openPermitCall, askLocal, closePermitCall } = await import('#lib/server/ai/permits.ts');
  const parent = crypto.randomUUID(),
    maker = crypto.randomUUID(),
    reviewer = crypto.randomUUID(),
    run = crypto.randomUUID();
  await db.exec(`insert into chats(id,title) values('${parent}','Play');
    insert into chats(id,title,context) values('${maker}','Build','handoff:${parent}'),('${reviewer}','Review','handoff:${parent}');
    insert into workflow_runs(id,parent_chat_id,title,status,stages)
      values('${run}','${parent}','Playbill','running','[{"id":"build","name":"Design"},{"id":"verify","name":"Review"}]');
    insert into workflow_tasks(id,run_id,stage_id,child_chat_id,agent_id,title,brief,target,workspace,status)
      values ('maker','${run}','build','${maker}','inline-1','Playbill','Make','{"cli":"codex"}','{}','running'),
        ('reviewer','${run}','verify','${reviewer}','builtin-reviewer','Details','Review','{}','{}','running');`);
  const visible = async (ids: string[]) => new Set(ids);
  const first = await teamActivity(visible, undefined, run);
  assert.equal(first.team?.run.agent, 'Codex');
  assert.equal(first.team?.run.agentId, undefined);
  assert.deepEqual(
    first.team?.steps.map((s) => s.agent),
    ['Codex', 'Scout']
  );
  assert.equal(first.team?.steps[0].files, undefined);
  assert.equal(first.team?.steps[0].finished, undefined);
  const call = openPermitCall(
    { scope: 'chat:' + reviewer, chat: reviewer, where: 'A chat' },
    [],
    true
  );
  t.after(() => closePermitCall(call));
  const pending = askLocal(
    call,
    { title: 'Check the poster?', detail: 'Read one file.', nativeCommand: true },
    { command: 'check' },
    new AbortController().signal
  );
  const list = await teamActivity(visible);
  const ticket = list.runs?.find((r) => r.runId === run);
  assert.equal(ticket?.agent, 'Scout');
  assert.equal(ticket?.chatId, reviewer);
  assert.equal(ticket?.stage, 'Review');
  assert.equal(ticket?.step, 2);
  assert.equal(ticket?.taskStatus, 'waiting_user');
  closePermitCall(call);
  await pending;
  let reads = 0;
  const changed = await teamActivity(
    async (ids) => {
      const allowed = new Set(ids);
      if (++reads > 1) allowed.delete(reviewer);
      return allowed;
    },
    first.teamRevision,
    run
  );
  assert.deepEqual(changed, {});
  assert.equal(reads, 2);
  assert.equal(
    await relatedTeam(async () => {
      throw Error('Unexpected visibility check');
    }, crypto.randomUUID()),
    undefined
  );
  await db.query('update chats set folder_id=$1 where id=$2', [crypto.randomUUID(), reviewer]);
  assert.equal(await relatedTeam(visible, maker), undefined);
  assert.deepEqual(await teamActivity(visible, undefined, run), {});
});

test('new teammates retain their identity in activity and usage without exposing internal prompts or deleted chats', async (t) => {
  const { db, mem, team, step, plan } = await import('./worker-fixture.ts');
  const { standInWorker } = await import('#lib/server/workflows/stand-in.ts');
  const { insertWorker, publish, steer } = await import('#lib/server/workflows/runner.ts');
  const { locked } = await import('#lib/server/workflows/store-types.ts');
  const { visibleRun } = await import('#lib/server/workflows/autonomy.ts');
  const { tokenReport } = await import('#lib/server/ai/usage.ts');
  const { teamActivity, relatedTeam } = await import('#lib/server/remote/team.ts');
  const { sidebarRuns } = await import('#lib/server/workflows/sidebar.ts');
  const { createChat } = await import('#lib/server/chats.ts');
  const { run, id, parent, tasks } = await team(t, []);
  const visible = async (ids: string[]) => new Set(ids);
  const feed = () => teamActivity(visible, undefined, id);
  const sidebar = async () =>
    (await sidebarRuns(db, { active: 0, limit: 2, perFolder: new Map() }, null)).find(
      (row) => row.id === id
    );
  const designer = step(parent, plan, 'Design');
  designer.workers = [
    standInWorker(
      {
        name: 'Art',
        specialty: 'hidden specialty',
        responsibilities: 'hidden instructions',
        guardrails: 'hidden guardrails',
        portrait: 5
      },
      designer.workers[0].target
    )
  ];
  const actor = designer.workers[0];
  await db.query('update workflow_runs set stages=$2 where id=$1', [
    id,
    JSON.stringify([{ ...designer, preset: true }])
  ]);
  assert.ok(await visibleRun(db, run));
  const waiting = await feed();
  assert.equal(waiting.team?.run.agent, 'Uuli');
  assert.equal(waiting.team?.steps.length, 0);
  const child = (await createChat({ context: 'handoff:' + parent })).id;
  await db.transaction(async (tx) => {
    await insertWorker(tx, run, designer);
    await tx.query(
      "update workflow_tasks set child_chat_id=$2,status='waiting_user',receipt=$3 where id=$1",
      [
        designer.id,
        child,
        JSON.stringify({ summary: 'Which style?', changedFiles: [{ path: 'hidden file' }] })
      ]
    );
    await publish(tx, run);
  });
  assert.equal((await feed()).team?.run.taskStatus, 'waiting_user');
  for (const [role, text, internal] of [
    ['you', 'Make it green.', false],
    ['you', 'hidden wakeup', true],
    ['uuli', 'I’ll ask Art.', false]
  ] as const)
    await db.query('insert into chat_messages(id,chat_id,role,text,trail) values($1,$2,$3,$4,$5)', [
      crypto.randomUUID(),
      parent,
      role,
      text,
      JSON.stringify({ teamRun: id, ...(internal && { internalPrompt: true }) })
    ]);
  const first = await feed();
  assert.equal(first.team?.run.agent, 'Art');
  assert.equal(first.team?.run.agentIcon, 'portrait:guest-5');
  assert.equal(first.team?.steps[0].agentId, actor.id);
  assert.equal(first.team?.steps[0].agentIcon, 'portrait:guest-5');
  assert.equal(first.team?.steps[0].summary, 'Which style?');
  assert.equal(first.team?.steps[0].files, 1);
  assert.deepEqual(first.team?.messages.map((m) => m.from).sort(), ['Uuli', 'You']);
  assert.equal(await relatedTeam(visible, child), id);
  const side = await sidebar();
  assert.equal(side?.stages[0].agent, 'Art');
  assert.equal(side?.stages[0].icon, actor.standIn?.icon);
  assert.doesNotMatch(JSON.stringify([first, waiting, side]), /hidden|profileId/);
  const [task] = await tasks();
  await db.transaction(async (tx) => {
    const current = (await locked(tx, id))!;
    await steer(tx, current, task, 'Green.', true);
    await publish(tx, current);
  });
  const followUp = await feed();
  assert.equal(followUp.team?.steps[0].attempt, 2);
  assert.equal(followUp.team?.steps[0].summary, undefined);
  assert.equal(followUp.team?.steps[0].files, undefined);
  for (const attempt of [1, 2]) {
    const key = await mem.startEgress({
      purpose: 'chat',
      to: 'claude',
      profile: null,
      model: 'sample',
      pieces: null,
      withheld: [],
      bytes: 10,
      tools: false,
      runId: id,
      taskId: designer.id,
      stageId: designer.id,
      stageAttempt: attempt,
      agentId: actor.id
    });
    await mem.finishEgress(key, { ok: true, tokens: 25, inputTokens: 20, outputTokens: 5, ms: 3 });
  }
  const usage = (await tokenReport('24h', new Date(Date.now() + 1000))).workflowUsage[
    'By Agent'
  ].find((row) => row.face?.id === actor.id);
  assert.equal(usage?.name, 'Art');
  assert.equal(usage.face?.icon, actor.standIn?.icon);
  assert.equal(usage.top, 'Design');
  assert.equal(usage.tasks, 1);
  assert.equal(usage.tokens, 50);
  assert.equal(usage.rework, 25);
  assert.doesNotMatch(JSON.stringify(usage), /hidden/);
  await db.query("update workflow_tasks set status='completed' where id=$1", [designer.id]);
  const integration = step(parent, plan, 'Combine');
  integration.workers[0].id = 'inline-integration';
  await db.transaction(async (tx) => {
    const current = (await locked(tx, id))!;
    await insertWorker(tx, current, integration);
    await publish(tx, current);
  });
  const combined = await feed();
  assert.equal(combined.team?.run.agent, 'Uuli');
  assert.equal(combined.team?.run.total, 2);
  assert.equal((await sidebar())?.stages[1].agent, 'Uuli');
  assert.ok(await visibleRun(db, run));
  await db.query('delete from chats where id=$1', [child]);
  assert.equal(await visibleRun(db, run), false);
  assert.deepEqual(await feed(), {});
  assert.equal(await sidebar(), undefined);
  assert.equal(await relatedTeam(visible, parent), undefined);
});

test('a worker that failed before receiving a chat can still report its launch problem', async (t) => {
  const { team, db, plan, step } = await import('./worker-fixture.ts');
  const { insertWorker, settle } = await import('#lib/server/workflows/runner.ts');
  const { receipt } = await import('#lib/server/workflows/receipt.ts');
  const { cancelWake } = await import('#lib/server/workflows/wakeups.ts');
  const { WorkflowError } = await import('#lib/server/workflows/errors.ts');
  const { visibleRun } = await import('#lib/server/workflows/autonomy.ts');
  const { teamActivity } = await import('#lib/server/remote/team.ts');
  const { parent, run, tasks, id } = await team(t, []);
  const worker = step(parent, plan);
  await insertWorker(db, run, worker);
  await db.query('update workflow_runs set stages=$2 where id=$1', [
    id,
    JSON.stringify(run.stages)
  ]);
  await db.query("update workflow_tasks set status='running' where id=$1", [worker.id]);
  const [task] = await tasks();
  const problem = new WorkflowError('provider_unavailable');
  await settle(
    db,
    task,
    { ...receipt(problem.userMessage), outcome: 'failed', error: problem.toJSON() },
    'failed'
  );
  cancelWake(id);
  assert.ok(await visibleRun(db, run));
  const feed = await teamActivity(async (ids) => new Set(ids), undefined, id);
  assert.equal(feed.team?.steps[0].summary, problem.userMessage);
});
