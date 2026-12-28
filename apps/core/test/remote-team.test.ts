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
