import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { useThrowawayHome } from './home.ts';
import { axis } from './fake-embed.ts';
import { fakeCli, isTitleRequest, type FakeAnswer } from './fake-cli.ts';

const root = useThrowawayHome('team-send', { scan: true });
const { useEmbedder, useReactor } = await import('@uuli/models');
const { memory } = await import('@uuli/memory');
const { useCliRunner } = await import('#lib/server/ai/run.ts');
const { coordinating, createChat, getChat, sendNow, tryAgain, waiting } =
  await import('#lib/server/chats.ts');
const { POST } = await import('../src/routes/api/chats/[id]/+server.ts');
const mem = await memory();
const db = mem.db;
const profileDir = join(root, 'profile');
mkdirSync(profileDir);
await mem.setSetting('access', {
  agent: { cli: 'claude', profileDir },
  aiReadsText: true,
  liveReads: true,
  sources: {},
  folders: []
});
useEmbedder(async (texts) => texts.map(() => axis(0)));
useReactor(async () => null);
const asks: {
  text: string;
  system: string;
  line: (event: unknown) => void;
  answer: (reply: FakeAnswer) => void;
}[] = [];
useCliRunner(
  fakeCli(async (run) => {
    if (!run.args.includes('-p')) return { stdout: '' };
    if (isTitleRequest(run)) return { value: { title: 'Team planning' } };
    const reply = Promise.withResolvers<FakeAnswer>();
    const system = run.chatInput?.system ?? run.args[run.args.indexOf('--system-prompt') + 1] ?? '';
    asks.push({
      text: run.input,
      system,
      line: (event) => run.onLine?.(JSON.stringify(event)),
      answer: reply.resolve
    });
    return reply.promise;
  }).runner
);
after(() => {
  useReactor(null);
  useEmbedder(null);
  useCliRunner(null);
});

async function until(ready: () => boolean) {
  for (let n = 0; n < 500 && !ready(); n++) await delay(10);
  assert.ok(ready());
}
async function fixture() {
  const { id } = await createChat({});
  const a = randomUUID(),
    b = randomUUID();
  await db.query(
    `insert into workflow_runs(id,parent_chat_id,title,status,stages)
    values($1,$3,'Orchard','running','[]'),($2,$3,'Meadow','completed','[]')`,
    [a, b, id]
  );
  const post = async (body: object) => {
    const response = await POST({
      params: { id },
      request: new Request('http://localhost/api/chats/' + id, {
        method: 'POST',
        headers: { Prefer: 'respond-async' },
        body: JSON.stringify(body)
      })
    } as Parameters<typeof POST>[0]);
    assert.equal(response.status, 202);
    const { accepted } = await response.json();
    assert.ok(accepted);
    return accepted;
  };
  return { id, a, b, post };
}
test('a Team chat send belongs to its parent once, and separates queued runs and ordinary turns', async () => {
  const { id, a, b, post } = await fixture();
  const start = asks.length;
  const first = { text: 'Inspect the orchard', team: { run: a, nonce: randomUUID() } };
  const [line, again] = await Promise.all([post(first), post(first)]);
  assert.equal(line, again);
  await until(() => asks.length === start + 1);
  await post({ text: 'Review the meadow', team: { run: b, nonce: randomUUID() } });
  await post({ text: 'What time is it?', now: true });
  assert.ok(coordinating(id, a));
  assert.ok(coordinating(id, b));
  assert.equal(sendNow(id), false);
  assert.equal(waiting(id).queued.length, 2);
  assert.ok(asks[start].system.includes('The user posted in Team chat for run ' + a));
  assert.ok(!asks[start].system.includes(b));
  assert.match(asks[start].system, /message_worker/);
  assert.doesNotMatch(asks[start].text, /Review the meadow|What time is it/);
  asks[start].answer({ text: 'Orchard checked.' });
  await until(() => asks.length === start + 2);
  assert.equal(coordinating(id, a), false);
  assert.equal(sendNow(id), false);
  assert.ok(asks[start + 1].system.includes('The user posted in Team chat for run ' + b));
  assert.ok(!asks[start + 1].system.includes(a));
  assert.doesNotMatch(asks[start + 1].text, /What time is it/);
  asks[start + 1].answer({ text: 'Meadow checked.' });
  await until(() => asks.length === start + 3);
  assert.doesNotMatch(asks[start + 2].system, /The user posted in Team chat/);
  asks[start + 2].answer({ text: 'Noon.' });
  await until(() => !waiting(id).thinking);
  assert.equal(await post(first), line);
  await assert.rejects(post({ ...first, text: 'Different question' }), { status: 409 });
  await assert.rejects(post({ ...first, team: { ...first.team, run: b } }), { status: 409 });
  const rows = (await getChat(id))!.messages;
  assert.deepEqual(
    rows.map((m) => [m.role, m.trail?.teamRun]),
    [
      ['you', a],
      ['uuli', a],
      ['you', b],
      ['uuli', b],
      ['you', undefined],
      ['uuli', undefined]
    ]
  );
  assert.equal(rows[0].trail?.teamNonce, first.team.nonce);
  assert.equal(rows[1].trail?.teamNonce, undefined);
  assert.equal(asks.length, start + 3);
  const usage = await db.query(
    "select run_id,task_id from egress where chat_id=$1 and purpose='chat' order by seq",
    [id]
  );
  assert.deepEqual(usage.rows, [
    { run_id: a, task_id: null },
    { run_id: b, task_id: null },
    { run_id: null, task_id: null }
  ]);
});

test('two questions queued for the same team can reach different responders', async () => {
  const { id, a, post } = await fixture();
  const start = asks.length;
  const question = (text: string) => post({ text, team: { run: a, nonce: randomUUID() } });
  await question('How is the work going?');
  await until(() => asks.length === start + 1);
  await question('Ask the first builder about fruit.');
  await question('Ask the other builder about seeds.');
  assert.equal(sendNow(id), false);
  asks[start].answer({ text: 'Checking.' });
  await until(() => asks.length === start + 2);
  assert.doesNotMatch(asks[start + 1].text, /about seeds/);
  asks[start + 1].answer({ text: 'Checking fruit.' });
  await until(() => asks.length === start + 3);
  assert.match(asks[start + 2].text, /about seeds/);
  asks[start + 2].answer({ text: 'Checking seeds.' });
  await until(() => !waiting(id).thinking);
});

test(
  'Try again releases the connection before a slow reply arrives',
  { timeout: 10000 },
  async () => {
    const { id, post } = await fixture();
    const start = asks.length;
    const line = await post({ text: 'Check the garden' });
    await until(() => asks.length === start + 1);
    asks[start].answer({ code: 1 });
    await until(() => !waiting(id).thinking);
    const failed = (await getChat(id))!.messages.at(-1)!;
    assert.ok(failed.failed);
    assert.equal(await post({ again: failed.id }), line);
    await until(() => asks.length === start + 2);
    assert.ok(waiting(id).thinking);
    asks[start + 1].answer({ text: 'Checked.' });
    await until(() => !waiting(id).thinking);
  }
);
test('a failed team answer keeps the same run on retry', async () => {
  const { id, a, post } = await fixture();
  const start = asks.length;
  await post({ text: 'Check apples', team: { run: a, nonce: randomUUID() } });
  await until(() => asks.length === start + 1);
  asks[start].answer({ code: 1 });
  await until(() => !waiting(id).thinking);
  const failed = (await getChat(id))!.messages.at(-1)!;
  assert.ok(failed.failed);
  assert.equal(failed.trail?.teamRun, a);
  const retry = tryAgain(id, failed.id);
  await post({ text: 'Keep this separate', now: true });
  await until(() => asks.length === start + 2);
  assert.ok(coordinating(id, a));
  assert.equal(sendNow(id), false);
  assert.doesNotMatch(asks[start + 1].text, /Keep this separate/);
  assert.ok(asks[start + 1].system.includes('The user posted in Team chat for run ' + a));
  asks[start + 1].answer({ text: 'Checked.' });
  const result = await retry;
  assert.ok(result && result !== 'busy');
  assert.equal(result.reply.trail?.teamRun, a);
  await until(() => asks.length === start + 3);
  asks[start + 2].answer({ text: 'Separate answer.' });
  await until(() => !waiting(id).thinking);
  const rows = (await getChat(id))!.messages;
  assert.deepEqual(
    rows.map((m) => m.trail?.teamRun),
    [a, a, undefined, undefined]
  );
});

test('mixed actions, cross-chat and private team sends do not create a message', async () => {
  const { id, a, post } = await fixture();
  const other = await fixture();
  const message = { text: 'Check pears', team: { run: a, nonce: randomUUID() } };
  await assert.rejects(post({ ...message, sendNow: true }), { status: 400 });
  await assert.rejects(post({ ...message, team: { ...message.team, nonce: 'bad' } }), {
    status: 400
  });
  await assert.rejects(other.post(message), { status: 409 });
  await db.query('update chats set title_private=true where id=$1', [id]);
  await assert.rejects(post(message), { status: 409 });
  assert.equal((await getChat(id))!.messages.length, 0);
  assert.equal((await getChat(other.id))!.messages.length, 0);
});

test('a queued team message rechecks privacy before asking and releases the queue on failure', async () => {
  const { id, a, post } = await fixture();
  const start = asks.length;
  await post({ text: 'First ordinary question' });
  await until(() => asks.length === start + 1);
  await post({ text: 'Keep this private', team: { run: a, nonce: randomUUID() } });
  await db.query('update chats set title_private=true where id=$1', [id]);
  asks[start].answer({ text: 'Ordinary reply.' });
  await until(() => !waiting(id).thinking);
  const rows = (await getChat(id))!.messages;
  assert.equal(asks.length, start + 1);
  assert.equal(rows.at(-1)?.trail?.teamRun, a);
  assert.ok(rows.at(-1)?.failed);
  assert.equal(coordinating(id, a), false);
  await assert.rejects(tryAgain(id, rows.at(-1)!.id), { status: 409 });
});

test('live parent activity stays in the right team and public updates survive the turn exactly once', async () => {
  const { id, a, b, post } = await fixture();
  const { GET } = await import('../src/routes/api/agents/+server.ts');
  for (const run of [a, b]) {
    await db.query("update workflow_runs set status='running', stages=$2 where id=$1", [
      run,
      JSON.stringify([{ id: 'review', name: 'Review', role: 'review', workspace: {} }])
    ]);
    await db.query(
      "insert into workflow_tasks(id,run_id,stage_id,stage_attempt,agent_id,title,brief,target,workspace,status) values($1,$1,'review',1,'builtin-reviewer','Review','Review','{}','{}','running')",
      [run]
    );
  }
  const details = async (run: string) => {
    const url = new URL('http://localhost/api/agents?details=' + run);
    return (await GET({ url } as Parameters<typeof GET>[0])).json() as Promise<
      import('#lib/chats/workflow-activity.ts').Details
    >;
  };
  const start = asks.length;
  await post({ text: 'How is it going?', team: { run: a, nonce: randomUUID() } });
  await until(() => asks.length === start + 1);
  const ask = asks[start];
  const message = (text: string) =>
    ask.line({
      type: 'item.completed',
      item: { type: 'agent_message', phase: 'commentary', text }
    });
  try {
    message('I’ll check the new preview.');
    message('password=hidden123');
    message('[private company P1-ABCD]');
    message('<thinking>internal detail</thinking>');
    ask.line({
      type: 'stream_event',
      event: {
        type: 'content_block_start',
        index: 1,
        content_block: {
          type: 'tool_use',
          id: 'call',
          name: 'mcp__uuli-local__dev_server',
          input: { command: 'hidden command' }
        }
      }
    });
    const first = await details(a);
    assert.equal(first.parentActivity?.status, 'Managing the preview');
    assert.deepEqual(
      first.parentActivity.updates.map((p) => p.text),
      ['I’ll check the new preview.']
    );
    assert.doesNotMatch(JSON.stringify(first), /hidden123|hidden command|P1-ABCD|internal detail/);
    const other = await details(b);
    assert.equal(other.parentActivity, undefined);
    assert.deepEqual(other.teamPosts, []);
    const second = await details(a);
    assert.deepEqual(second.parentActivity, first.parentActivity);
    assert.deepEqual(
      second.teamPosts?.map((p) => p.text),
      ['How is it going?']
    );
    ask.line({ type: 'stream_event', event: { type: 'content_block_stop', index: 1 } });
    ask.line({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 'call', content: 'hidden output' }] }
    });
    const snapshot = await details(a);
    assert.deepEqual(
      snapshot.teamHistory?.map((item) => item.text),
      ['Managing the preview']
    );
    assert.doesNotMatch(JSON.stringify(snapshot.teamHistory), /hidden/);
    message('I checked the preview.');
    await db.query('update chats set title_private=true where id=$1', [id]);
    await assert.rejects(details(a), { status: 403 });
    await db.query('update chats set title_private=false where id=$1', [id]);
  } finally {
    ask.answer({ text: 'I checked the preview.' });
  }
  await until(() => !waiting(id).thinking);
  const done = await details(a);
  assert.equal(done.parentActivity, undefined);
  assert.deepEqual(
    done.teamHistory?.map((item) => item.text),
    ['Managing the preview']
  );
  assert.deepEqual((await details(b)).teamHistory, []);
  assert.deepEqual(
    done.teamPosts?.map((p) => p.text),
    ['How is it going?', 'I’ll check the new preview.', 'I checked the preview.']
  );
  assert.deepEqual((await details(b)).teamPosts, []);
  await db.query('update chats set archived_at=now() where id=$1', [id]);
  assert.deepEqual((await details(a)).teamPosts, []);
});

test('worker posts and safe actions survive refresh and completion, scoped to the publishing attempt', async () => {
  const { id, a, b } = await fixture();
  const child = (await createChat({})).id;
  const task = randomUUID();
  await db.query(
    "insert into workflow_tasks(id,run_id,stage_id,stage_attempt,agent_id,title,brief,target,workspace,status,child_chat_id) values($1,$2,'review',1,'builtin-reviewer','Review','Review','{}','{}','running',$3)",
    [task, a, child]
  );
  const { AnswerProgress } = await import('#lib/server/chat-progress.ts');
  const { savedHistory } = await import('#lib/server/workflows/parent-activity.ts');
  const progress = new AnswerProgress('Private brief', []);
  progress.asking('codex', true);
  progress.update('Before the assignment.');
  progress.workerRole = { run: a, task, attempt: 1 };
  progress.update('I found the missing keyboard handler.');
  for (const id of ['check1', 'check2']) {
    progress.line({
      type: 'item.started',
      item: { type: 'command_execution', id, command: 'secret' }
    });
    progress.line({
      type: 'item.completed',
      item: { type: 'command_execution', id, exit_code: 0 }
    });
  }
  progress.update('I added a regression test.');
  progress.update('I added a regression test.');
  progress.update('password=hidden123');
  const live = progress.teamHistory(a, task);
  assert.deepEqual(live.map((i) => i.text).sort(), [
    'I added a regression test.',
    'I found the missing keyboard handler.',
    'Running a command'
  ]);
  assert.deepEqual(progress.teamHistory(a, 'wrong'), []);
  const trail = progress.finish();
  const posts = trail.updates!.slice(0, 2);
  trail.updates = trail.updates!.slice(2);
  for (const part of [{ posts }, trail]) {
    await db.query(
      "insert into chat_messages(id,chat_id,role,text,trail) values($1,$2,'uuli','private text',$3)",
      [randomUUID(), child, JSON.stringify(part)]
    );
  }
  const saved = await savedHistory(db, id, a);
  assert.deepEqual(saved.map((p) => p.id).sort(), live.map((p) => p.id).sort());
  assert.deepEqual(await savedHistory(db, id, b), []);
  const { event } = await import('#lib/server/workflows/store-types.ts');
  await event(db, a, 'worker_started', { attempt: 1 }, task);
  await event(db, a, 'worker_completed', { attempt: 1, summary: 'The handlers are ready.' }, task);
  const first = await savedHistory(db, id, a);
  assert.equal(first.filter((i) => i.text === 'Started work').length, 1);
  assert.equal(first.filter((i) => i.text === 'The handlers are ready.').length, 0);
  await db.query('update workflow_tasks set stage_attempt=2 where id=$1', [task]);
  const next = await savedHistory(db, id, a);
  assert.equal(next.filter((i) => i.text === 'The handlers are ready.').length, 1);
  assert.ok(next.every((i) => i.task === task && i.attempt === 1));
  assert.doesNotMatch(JSON.stringify(saved), /private|secret|hidden|Before/);
});
