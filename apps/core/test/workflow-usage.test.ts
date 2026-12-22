import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
import type { Details, Ticket } from '../src/lib/chats/workflow-activity.ts';

useThrowawayHome('workflow-usage', { scan: true });
const { memory } = await import('@uuli/memory');
const { GET } = await import('../src/routes/api/agents/+server.ts');
const { tokenCounts } = await import('../src/lib/server/ai/call-log.ts');
const { usageBreakdown } = await import('../src/lib/chats/workflow-activity.ts');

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
  assert.equal(usageBreakdown(steps), '306 cached · 30 cache write · 33 fresh · 6 out');
  assert.equal(usageBreakdown(steps[0]), '200 cached · 20 cache write · 2 out');
  assert.equal(usageBreakdown(steps[2]), '6 cached · 3 out');
});

test('usage keeps the exact total separate from compact segments and omits empty counts', () => {
  const base = { stage: 'review', agent: 'reviewer', attempt: 1, tokens: 100, ms: 7 };
  assert.equal(usageBreakdown([base]), '');
  assert.equal(usageBreakdown({ ...base, inputTokens: 100, outputTokens: 0 }), '');
  assert.equal(usageBreakdown([{ ...base, inputTokens: 100 }]), '100 fresh');
  assert.equal(
    usageBreakdown([
      {
        ...base,
        tokens: 32_542_000,
        inputTokens: 32_290_000,
        cacheReadTokens: 29_700_000,
        cacheWriteTokens: 1_490_000,
        outputTokens: 252_000
      }
    ]),
    '29.7M cached · 1.5M cache write · 1.1M fresh · 252K out'
  );
});
