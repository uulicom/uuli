import '../../../packages/platform/test/mac-fixtures.ts';
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('phone-budget', { scan: true, tmp: true });
const catalog = await import('#lib/server/chat-models.ts');
const profiles = Array.from({ length: 20 }, (_, i) => ({
  id: 'provider' + i,
  label: 'Garden ' + i,
  cli: 'codex',
  saved: {},
  inherited: { model: 'garden', effort: 'high' },
  models: [{ id: 'garden', label: 'Garden', efforts: ['high'], defaultEffort: 'high' }]
}));
mock.module('#lib/server/chat-models.ts', {
  exports: {
    ...catalog,
    catalog: async () => ({ primary: 'provider19', choice: { profile: 'provider18' }, profiles })
  }
});
const repo = await import('#lib/server/remote/workbench-repo.ts');
const repoTurn = {
  turnId: crypto.randomUUID(),
  createdAt: new Date().toISOString(),
  added: 300,
  removed: 300,
  filesChanged: 10
};
mock.module('#lib/server/remote/workbench-repo.ts', {
  exports: { ...repo, repoSummary: async () => ({ repository: true, repoTurn }) }
});
const chats = await import('#lib/server/chats.ts');
mock.module('#lib/server/chats.ts', {
  exports: { ...chats, watchAnswer: () => () => {}, waiting: () => ({ queued: ['pending'] }) }
});
const { memory } = await import('@uuli/memory');
const { desktopBridge } = await import('#lib/server/remote/bridge.ts');
const peer = {
  deviceId: crypto.randomUUID(),
  label: 'Pocket',
  identityPubKey: 'fixture',
  dhPubKey: 'fixture'
};
const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v));
const max = 112 * 1024;

test('chats.read reserves the team, repository, queue and agent envelope before packing messages', async (t) => {
  const mem = await memory();
  await mem.setSetting('access', { sources: {}, folders: [], privateMode: false });
  const { db } = mem;
  const chatId = crypto.randomUUID(),
    teamRunId = crypto.randomUUID(),
    agent = 'a'.repeat(230);
  await db.query("insert into chats(id,title,context) values($1,'Garden',$2)", [
    chatId,
    'agent:' + agent
  ]);
  await db.query(
    "insert into workflow_runs(id,parent_chat_id,title,status,stages) values($1,$2,'Survey','running','[]')",
    [teamRunId, chatId]
  );
  const padding = max - 512 - 7 * (bytes({ role: 'user', text: '' }) + 1) - 6 * 18000;
  for (let i = 0; i < 7; i++)
    await db.query("insert into chat_messages(id,chat_id,role,text) values($1,$2,'you',$3)", [
      crypto.randomUUID(),
      chatId,
      i === 0 ? 'x'.repeat(padding) : '花'.repeat(6000)
    ]);
  const bridge = desktopBridge(
    () => true,
    async () => {}
  );
  t.after(() => bridge.close());
  const result = await bridge.action({ type: 'chats.read', chatId }, [], () => {}, peer);
  assert.ok(bytes(result) <= max);
  assert.equal(result.messages?.length, 6);
  assert.equal(result.teamRunId, teamRunId);
  assert.equal(result.repository, true);
  assert.deepEqual(result.repoTurn, repoTurn);
  assert.equal(result.agent, agent);
  assert.equal(result.queued, true);
  assert.equal(result.queueDepth, 1);
});

test('options.read keeps active specialists, global agents and preferred profiles in a large catalog', async (t) => {
  const mem = await memory();
  await mem.setSetting('access', { sources: {}, folders: [], privateMode: false });
  const chatId = crypto.randomUUID();
  await mem.db
    .exec(`insert into chat_folders(id,name) select 'f'||i,'Garden '||i from generate_series(0,19) i;
insert into agents(id,name,slug,role,scope,folder_id,icon,summary,instructions,target)
select 'a'||i,'Specialist '||i,'a'||i,'custom','folder','f'||(i%20),'layers',repeat('花',240),'Garden','{}' from generate_series(0,299) i;
insert into chats(id,title,folder_id,context) values('${chatId}','Notes','f19','agent:a299');`);
  const bridge = desktopBridge(
    () => true,
    async () => {}
  );
  t.after(() => bridge.close());
  const reply = await bridge.action({ type: 'options.read', chatId }, [], () => {}, peer);
  assert.ok(bytes(reply) <= max);
  const o = reply.options!;
  assert.equal(o.truncated, true);
  assert.ok(o.folders.some((f) => f.id === 'f19'));
  assert.equal(o.agents.filter((a) => a.folder === 'f19').length, 15);
  assert.ok(o.agents.some((a) => !a.folder));
  for (const id of ['provider18', 'provider19'])
    assert.ok(o.profiles.some((p) => p.id === id && p.models.length));
});
