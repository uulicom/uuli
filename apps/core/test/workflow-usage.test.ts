import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
import type { Details, Ticket } from '../src/lib/chats/workflow-activity.ts';

useThrowawayHome('workflow-usage', { scan: true });
const { memory } = await import('@uuli/memory');
const { GET } = await import('../src/routes/api/agents/+server.ts');
const { tokenCounts } = await import('../src/lib/server/ai/call-log.ts');
const { runTotals } = await import('../src/lib/chats/token-mix.ts');

async function board(query: string) {
  const url = new URL('http://localhost/api/agents?' + query);
  return (await GET({ url } as Parameters<typeof GET>[0])).json();
}

test('the board shows the latest task while usage counts every pass in a shared chat once', async () => {
  const mem = await memory();
  await mem.db.exec(`insert into chats(id,title) values('parent','Orchard');
    insert into chats(id,title,context) values('worker','Build','handoff:parent');
    insert into workflow_runs(id,parent_chat_id,title,status,stages)
      values('run','parent','Orchard','running','[{"id":"build","name":"Build","role":"build","workspace":{}}]');
    insert into workflow_tasks(id,run_id,stage_id,child_chat_id,stage_attempt,agent_id,title,brief,target,workspace,status)
      values('first','run','build','worker',1,'builtin-builder','Build','Build','{}','{}','completed'),
            ('second','run','build','worker',2,'builtin-builder','Rework','Fix','{}','{}','running')`);
  const worker = tokenCounts(
    {
      input_tokens: 9,
      cache_read_input_tokens: 100,
      cache_creation_input_tokens: 10,
      output_tokens: 1
    },
    'claude',
    true
  );
  const agy = tokenCounts(
    { input_tokens: 9, cache_read_tokens: 100, cache_write_tokens: 10, output_tokens: 1 },
    'agy',
    true
  );
  const parent = tokenCounts(
    { input_tokens: 12, cached_input_tokens: 6, output_tokens: 3 },
    'codex',
    true
  );
  for (const taskId of ['first', 'first', 'second', undefined]) {
    const id = await mem.startEgress({
      purpose: 'chat',
      to: taskId === 'second' ? 'agy' : taskId ? 'claude' : 'codex',
      profile: null,
      model: 'sample',
      pieces: null,
      withheld: [],
      bytes: 10,
      tools: false,
      runId: 'run',
      chatId: taskId ? 'worker' : 'parent',
      taskId
    });
    await mem.finishEgress(id, {
      ok: true,
      ...(taskId === 'second' ? agy : taskId ? worker : parent),
      ms: 7
    });
  }
  const tickets: Ticket[] = await board('parent=parent');
  assert.deepEqual(
    tickets.map((t) => [t.task, t.child, Number(t.tokens)]),
    [['second', 'worker', 375]]
  );
  const { steps }: Details = await board('details=second');
  assert.deepEqual(
    steps.map((s) => [
      s.task ?? s.stage,
      s.tokens,
      s.inputTokens,
      s.outputTokens,
      s.cacheReadTokens,
      s.cacheWriteTokens,
      s.ms
    ]),
    [
      ['first', 240, 238, 2, 200, 20, 14],
      ['second', 120, 119, 1, 100, 10, 7],
      ['Orchestrator', 15, 12, 3, 6, 0, 7]
    ]
  );
  assert.equal(runTotals(steps).tokens, 375);
  assert.deepEqual(
    runTotals(steps).parts.map((p) => p.count),
    [306, 30, 33, 6]
  );
  assert.deepEqual(
    runTotals([steps[0]]).parts.map((p) => p.count),
    [200, 20, 18, 2]
  );
  assert.deepEqual(
    runTotals([steps[2]]).parts.map((p) => p.count),
    [6, 0, 6, 3]
  );
});

test('Team chat shows just the posts shared with this run in its own parent', async () => {
  const { db } = await memory();
  await db.exec(`insert into chats(id,title) values('host','Garden'),('other','Elsewhere');
    update chats set context='agent:builtin-architect' where id='host';
    insert into chats(id,title,context) values('child','Build','handoff:host');
    insert into workflow_runs(id,parent_chat_id,title,status,stages)
      values('shared','host','Garden','running','[{"id":"build","name":"Build","role":"build","workspace":{}}]');
    insert into workflow_tasks(id,run_id,stage_id,child_chat_id,stage_attempt,agent_id,title,brief,target,workspace,status)
      values('task','shared','build','child',1,'builtin-builder','Build','Build','{}','{}','running');
    insert into chat_messages(id,chat_id,role,text,trail) values
      ('q','host','you','Question','{"teamRun":"shared","teamNonce":"private-tag"}'),
      ('r','host','uuli','Reply','{"teamRun":"shared"}'),
      ('s','host','you','Other team','{"teamRun":"different"}'),
      ('t','host','uuli','Parent only',null),
      ('u','child','uuli','Worker only','{"teamRun":"shared"}'),
      ('v','other','you','Other parent','{"teamRun":"shared"}');`);
  const details: Details = await board('details=task');
  assert.equal(details.coordinating, false);
  assert.deepEqual(
    details.teamPosts?.map(({ role, text }) => [role, text]),
    [
      ['you', 'Question'],
      ['uuli', 'Reply']
    ]
  );
  assert.ok(!JSON.stringify(details.teamPosts).includes('private-tag'));
  const [host] = await board('parent=host');
  assert.equal(host.teamMessages, 2);
  assert.equal(host.parentAgent.name, 'Leo');
  assert.equal(host.parentState, 'idle');
  await db.exec(
    `insert into workflow_events(id,run_id,kind,payload) values('update','shared','coordinator_update','{"text":"I am checking the result."}')`
  );
  assert.equal((await board('details=task')).teamPosts.at(-1).text, 'I am checking the result.');
  await db.exec("update chats set title_private=true where id='host'");
  await assert.rejects(board('details=task'), { status: 403 });
  await db.exec("update chats set title_private=false, archived_at=now() where id='host'");
  assert.deepEqual((await board('details=task')).teamPosts, []);
});

test('usage keeps the exact total separate from compact segments and distinguishes unreported counts', () => {
  const base = { stage: 'review', agent: 'reviewer', attempt: 1, tokens: 100, ms: 7 };
  assert.equal(runTotals([base]).parts.at(-1)?.label, 'Unspecified');
  assert.deepEqual(
    runTotals([{ ...base, inputTokens: 100, outputTokens: 0 }]).parts.map((p) => p.count),
    [0, 0, 100, 0]
  );
  const large = runTotals([
    {
      ...base,
      tokens: 32_542_000,
      inputTokens: 32_290_000,
      cacheReadTokens: 29_700_000,
      cacheWriteTokens: 1_490_000,
      outputTokens: 252_000
    }
  ]);
  assert.equal(large.tokens, 32_542_000);
  assert.deepEqual(
    large.parts.map((p) => p.count),
    [29_700_000, 1_490_000, 1_100_000, 252_000]
  );
});
