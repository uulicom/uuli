import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fakeCli } from './fake-cli.ts';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('handoff-status', { scan: true, closeMemory: true });
const { memory } = await import('@uuli/memory');
const { ownWords } = await import('#lib/server/chat/own-words.ts');
const { openTurn, closeTurn } = await import('#lib/server/live/turn.ts');
const { handleLocalMcp } = await import('#lib/server/live/server.ts');
const { receipt } = await import('#lib/server/workflows/receipt.ts');
const { startSummaries, summariesIdle } = await import('#lib/server/workflows/summary.ts');
const { useCliRunner } = await import('#lib/server/ai/run.ts');
const agent = { cli: 'claude' as const };
const access = { agent, liveReads: true, aiReadsText: true, folders: [], sources: {} };
const mem = await memory();
const db = mem.db;
await mem.setSetting('access', access);
const stages = ['plan', 'build', 'review'];
const providers = ['codex', 'claude', 'agy'] as const;
const usage = {
  tokens: 64,
  inputTokens: 48,
  outputTokens: 16,
  cacheReadTokens: 12,
  cacheWriteTokens: 4
};
await db.exec(`insert into chats(id,title) values('host','Orchard');
insert into chat_messages(id,chat_id,role,text) values('inspect','host','you','Check the workers.');
insert into workflow_runs(id,parent_chat_id,status,title,stages,current_stage_index,artifacts)
values('chain','host','completed','Autumn','[{"workers":[{}],"id":"plan","name":"Plan","envelope":{"version":1,"posture":"plan","maxConcurrency":3,"approvedProviders":[{"cli":"claude","profileId":"hidden-profile"}],"allowLocalPreviews":false}},{"workers":[{}],"id":"build","name":"Build"},{"workers":[{}],"id":"review","name":"Review"}]',2,'{"plan":{"content":"Pear orchard"}}');`);
for (const [index, stage] of stages.entries()) {
  const cli = providers[index];
  const model = cli + '-example';
  const task = stage + '-task';
  const child = 'child-' + stage;
  await db.query("insert into chats(id,title,context) values($1,$2,'handoff:host')", [
    child,
    'Orchard ' + stage
  ]);
  const report = receipt(
    stage + ' ' + 'x'.repeat(3000),
    {
      guidance: 'g'.repeat(800),
      checks: [
        {
          name: stage + ' suite api_key=hidden-token /Users/secret/project',
          passed: index !== 1,
          detail: 'evidence ' + 'd'.repeat(800)
        }
      ]
    },
    'feature/' + stage
  );
  report.worktreePath = '/Users/secret/project';
  await db.query(
    `insert into workflow_tasks(id,run_id,stage_id,child_chat_id,agent_id,status,title,brief,target,workspace,receipt,started_at,finished_at)
 values($1,'chain',$2,$3,'builtin-builder','completed',$2,'Never share','{}','{"checkout":"/tmp/private"}',$4,'2026-01-01 00:00:00Z','2026-01-01 00:00:02.234Z')`,
    [task, stage, child, JSON.stringify(report)]
  );
  await db.query('update workflow_tasks set target=$1 where id=$2', [
    JSON.stringify({ cli, model, mode: 'ask', effort: 'high', profileId: 'hidden-profile' }),
    task
  ]);
  for (const taskId of [task, task, undefined]) {
    const id = await mem.startEgress({
      purpose: 'chat',
      to: cli,
      profile: null,
      model,
      pieces: null,
      withheld: [],
      bytes: 10,
      tools: false,
      runId: 'chain',
      taskId
    });
    await mem.finishEgress(id, {
      ok: true,
      ms: 99,
      tokens: 32,
      inputTokens: 24,
      outputTokens: 8,
      cacheReadTokens: 6,
      cacheWriteTokens: 2
    });
  }
}
async function progress() {
  const turn = openTurn({
    agent,
    access,
    chat: 'host',
    list: { line: 'inspect', chat: 'host', own: ownWords('Check the workers.'), done: [] },
    firstLine: 1,
    now: new Date()
  })!;
  turn.canStartChats = true;
  try {
    const result = await handleLocalMcp(
      new Request('http://127.0.0.1/mcp/local?scope=other', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: 'Bearer ' + turn.token,
          'mcp-protocol-version': '2025-06-18'
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'check_workers', arguments: { runId: 'chain' } }
        })
      })
    );
    assert.equal(result.status, 200);
    const answer = await result.json();
    assert.ok(answer.result?.content, JSON.stringify(answer));
    return answer.result.content[0].text as string;
  } finally {
    closeTurn(turn);
  }
}
const fenced = /<(their_words_[a-f0-9]{24})>(\{.*?)<\/\1>/gs;
test('the parent receives fenced worker summaries without private profile, checkout or transcript data', async () => {
  const result = await progress();
  assert.doesNotMatch(
    result,
    /hidden-token|hidden-profile|Never share|\/tmp\/private|\/Users\/secret/
  );
  const rows = [...result.matchAll(fenced)].map((m) => JSON.parse(m[2]));
  assert.equal(rows.length, 1, result.slice(0, 700));
  assert.equal(rows[0].runId, 'chain');
  assert.equal(rows[0].workers.length, 3);
  for (const [i, stage] of stages.entries()) {
    const worker = rows[0].workers.find(
      (w: { workerId: string }) => w.workerId === stage + '-task'
    );
    assert.ok(worker.who.includes(providers[i] + '-example'));
    assert.equal(worker.mode, 'ask');
    assert.equal(worker.status, 'completed');
    assert.ok(worker.lastMessage.startsWith(stage + ' '));
    assert.ok(worker.lastMessage.length <= 3000);
  }
});
const fake = fakeCli(() => ({ text: 'Reviewed.' }));
useCliRunner(fake.runner);
after(() => useCliRunner(null));
async function summarize(id: string) {
  await db.query(
    `insert into workflow_events(id,run_id,kind,payload) values($1,'chain','parent_summary','{"state":"pending"}')`,
    [id]
  );
  await startSummaries(db);
  for (let i = 0; i < 300 && !summariesIdle(); i++) await delay(10);
  assert.ok(summariesIdle());
}
test('one legacy parent summary contains all stages in order beyond 4000 characters', async () => {
  // Historical runs have no orchestrating parent to write a finish_run summary.
  await db.query("update workflow_runs set stages=stages #- '{0,envelope}' where id='chain'");
  await summarize('notice');
  assert.equal(fake.runs.length, 1);
  const prompt = fake.runs[0].input;
  assert.doesNotMatch(
    prompt,
    /hidden-token|hidden-profile|Never share|\/tmp\/private|\/Users\/secret/
  );
  const block = [...prompt.matchAll(fenced)].find((m) => m[2].includes('Autumn'));
  assert.ok(block);
  const rows = JSON.parse(block[2]).receipts;
  assert.equal(rows.length, 3);
  for (const [i, stage] of stages.entries()) {
    const r = rows[i];
    assert.equal(r.stage, stage);
    assert.equal(r.provider, providers[i]);
    assert.equal(r.model, providers[i] + '-example');
    assert.equal(r.effort, 'high');
    assert.equal(r.durationMs, 2234);
    for (const [key, value] of Object.entries(usage)) assert.equal(r[key], value);
    assert.equal(r.summary.length, 800);
    assert.equal(r.checks[0].detail.length, 300);
    assert.equal(r.checks[0].passed, i !== 1);
  }
});
test('a private middle stage is absent from status and blocks automatic delivery', async () => {
  await db.exec("update chats set title_private=true where id='child-build'");
  const result = await progress();
  assert.doesNotMatch(result, /child-build|build-task|claude-example/);
  assert.doesNotMatch(result, /review-task|agy-example/);
  const before = fake.runs.length;
  await summarize('private-notice');
  assert.equal(fake.runs.length, before);
});
