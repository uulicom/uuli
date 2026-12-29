import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { useThrowawayHome } from './home.ts';
import { axis } from './fake-embed.ts';
import { fakeCli, type FakeAnswer } from './fake-cli.ts';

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
const asks: { text: string; system: string; answer: (reply: FakeAnswer) => void }[] = [];
useCliRunner(
  fakeCli(async (run) => {
    if (!run.args.includes('-p')) return { stdout: '' };
    const reply = Promise.withResolvers<FakeAnswer>();
    const system = run.chatInput?.system ?? run.args[run.args.indexOf('--system-prompt') + 1] ?? '';
    asks.push({ text: run.input, system, answer: reply.resolve });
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
  assert.match(asks[start].system, /workflow_plan action ask/);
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
