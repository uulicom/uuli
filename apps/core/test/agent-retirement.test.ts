import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
useThrowawayHome('agent-retirement', { scan: true, closeMemory: true });
const { memory } = await import('@uuli/memory');
const { impact, changeRoster, collectRetired } =
  await import('../src/lib/server/workflows/retirement.ts');
const { roster, teamRoster } = await import('../src/lib/server/workflows/store.ts');
const { compile, starters, library } = await import('../src/lib/server/workflows/library.ts');
const { agentBrief } = await import('../src/lib/server/workflows/agent-chat.ts');
const { tokenReport } = await import('../src/lib/server/ai/usage.ts');
const { GET, POST } = await import('../src/routes/api/agents/+server.ts');
const { inactiveStarter, missingAgents } = await import('../src/lib/chats/team.ts');
const targets = [{ profileId: 'test', cli: 'codex' as const, mode: 'plan' as const }];
const mem = await memory();
const db = mem.db;
const avatar = 'avatar:' + 'e'.repeat(64);
const change = (input: unknown) => changeRoster(db, input, targets);
const post = async (body: unknown) =>
  (
    await POST({
      request: new Request('http://localhost/api/agents', {
        method: 'POST',
        body: JSON.stringify(body)
      })
    } as Parameters<typeof POST>[0])
  ).json();

test('an unavailable login preserves starter attribution without making the agent selectable', async () => {
  const id = 'builtin-pm';
  const disconnected = { ...(await teamRoster(db, undefined, [])), profiles: [] };
  assert.equal(
    disconnected.agents.some((a) => a.id === id),
    false
  );
  assert.deepEqual(inactiveStarter(id, disconnected), { id, name: 'Mira', icon: 'portrait:pm' });
  assert.equal(inactiveStarter('unknown', disconnected), undefined);
  assert.equal(inactiveStarter(id), undefined);
  const agents = await roster(db, undefined, targets);
  assert.equal(inactiveStarter(id, { ...disconnected, agents }), undefined);
  assert.equal(inactiveStarter(id, { ...disconnected, removed: agents }), undefined);
});

test('removal preserves history, warns about all affected stages and blocks relaunch', async () => {
  await db.query(
    "insert into agents(id,name,slug,role,scope,icon,summary,instructions,target) values('fern','Fern','fern','custom','global',$1,'Researcher','Read the notes',$2)",
    [avatar, JSON.stringify(targets[0])]
  );
  await mem.setSetting('agent-' + avatar, 'saved');
  await mem.setSetting('folder-defaults:garden', { agentNotes: { fern: 'Seeds', other: 'Keep' } });
  const stages = starters()
    .find((w) => w.slug === 'pr-review')!
    .stages.map((s, i) =>
      i ? { ...s, agentId: 'fern' } : { ...s, agentIds: ['fern', 'builtin-reviewer'] }
    );
  await db.query(
    "insert into workflows(id,name,slug,scope,folder_id,stages) values('garden','Garden','garden','folder','garden',$1)",
    [JSON.stringify(stages)]
  );
  await db.exec("insert into chats(id,title,context) values('chat','Garden','agent:fern')");
  await db.query(
    "insert into workflow_runs(id,parent_chat_id,title,status,stages) values('run','chat','Grow','waiting_gate',$1)",
    [JSON.stringify(stages)]
  );
  await db.exec(
    "insert into egress(id,at,purpose,to_ai,bytes,tokens,agent_id,run_id,ok) values('item',now(),'chat','codex',10,123,'fern','run',true)"
  );
  assert.match((await agentBrief('chat', 'agent:fern', 'codex'))!, /Read the notes/);
  const url = new URL('http://localhost/api/agents?impact=fern');
  const info = await (await GET({ url } as Parameters<typeof GET>[0])).json();
  assert.equal(info.active, 1);
  assert.deepEqual(
    info.stages.map((s: { number: number; name: string }) => [s.name, s.number]),
    [
      ['Garden', 1],
      ['Garden', 2]
    ]
  );
  assert.ok(!info.replacements.includes('builtin-reviewer'));
  const { token } = await post({
    action: 'delete',
    agentId: 'fern',
    revision: info.revision,
    replacement: null
  });
  const { agents, removed } = await teamRoster(db, undefined, targets);
  assert.ok(!agents.find((a) => a.id === 'fern'));
  assert.equal(removed[0]?.icon, avatar);
  assert.equal(await agentBrief('chat', 'agent:fern', 'codex'), undefined);
  assert.equal(missingAgents(stages[0], agents)[0], 'fern');
  assert.throws(() => compile(stages, agents));
  assert.deepEqual(await mem.getSetting('folder-defaults:garden'), {
    agentNotes: { other: 'Keep' }
  });
  assert.deepEqual(
    (await db.query("select stages from workflow_runs where id='run'")).rows[0].stages,
    JSON.parse(JSON.stringify(stages))
  );
  const group = (await tokenReport('24h')).workflowUsage['By Agent'][0];
  assert.equal(group.tokens, 123);
  assert.deepEqual(group.face, {
    name: 'Fern',
    id: 'fern',
    icon: avatar,
    removed: true,
    role: 'Researcher'
  });
  await post({ action: 'undo-delete', agentId: 'fern', token });
  assert.ok((await roster(db, undefined, targets)).some((a) => a.id === 'fern'));
  assert.deepEqual(await mem.getSetting('folder-defaults:garden'), {
    agentNotes: { fern: 'Seeds', other: 'Keep' }
  });
});

test('replacement validates impact, swaps parallel and single stages, and undo preserves newer edits', async () => {
  const { revision } = await impact(db, 'fern', undefined, targets);
  const request = { action: 'delete', agentId: 'fern', revision, replacement: 'builtin-architect' };
  await assert.rejects(change({ ...request, replacement: 'builtin-reviewer' }));
  await assert.rejects(change({ ...request, revision: 'stale' }));
  const { token } = (await change(request)) as { token: string };
  const garden = async () => (await library(db, 'garden')).find((w) => w.id === 'garden')!.stages;
  assert.deepEqual((await garden())[0].agentIds, ['builtin-architect', 'builtin-reviewer']);
  assert.equal((await garden())[1].agentId, 'builtin-architect');
  await mem.setSetting('folder-defaults:garden', { agentNotes: { fern: 'Changed' } });
  await change({ action: 'undo-delete', agentId: 'fern', token });
  assert.deepEqual((await garden())[0].agentIds, ['fern', 'builtin-reviewer']);
  assert.equal((await garden())[1].agentId, 'fern');
  assert.deepEqual(await mem.getSetting('folder-defaults:garden'), {
    agentNotes: { fern: 'Changed' }
  });
  const second = (await change(request)) as { token: string };
  await db.exec("update workflows set updated_at=clock_timestamp(),stages='[]' where id='garden'");
  await change({ action: 'undo-delete', agentId: 'fern', token: second.token });
  assert.deepEqual(await garden(), []);
});
test('implicit starter stays removed until restored, even after collection', async () => {
  const agentId = 'builtin-pm';
  const info = await impact(db, agentId, undefined, targets);
  assert.ok(info.stages.some((s) => s.name === 'Build from an idea'));
  await change({ action: 'delete', agentId, revision: info.revision, replacement: null });
  await db.exec("update agents set deleted_at=now()-interval '5 minutes' where id='builtin-pm'");
  await collectRetired(db);
  assert.ok(!(await roster(db, undefined, targets)).some((a) => a.id === agentId));
  await post({ action: 'restore-starters' });
  assert.ok((await roster(db, undefined, targets)).some((a) => a.id === agentId));
});
test('collection waits for Undo, all history and usage before freeing an orphaned avatar', async () => {
  const info = await impact(db, 'fern', undefined, targets);
  await change({ action: 'delete', agentId: 'fern', revision: info.revision, replacement: null });
  await db.exec("update agents set deleted_at=now()-interval '5 minutes' where id='fern'");
  await collectRetired(db);
  assert.equal(await mem.getSetting('agent-' + avatar), 'saved');
  await db.exec("delete from chats where id='chat'");
  await collectRetired(db);
  assert.equal(await mem.getSetting('agent-' + avatar), 'saved');
  await db.exec("delete from egress where id='item'");
  await collectRetired(db);
  assert.equal((await db.query("select 1 from agents where id='fern'")).rows.length, 0);
  assert.equal(
    (await db.query('select 1 from settings where key=$1', ['agent-' + avatar])).rows.length,
    0
  );
});
