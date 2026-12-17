import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('connector-writes');
const { memory } = await import('@uuli/memory');
const { createChat, getChat } = await import('../src/lib/server/chats.ts');
const { connectorWrites, writeReport } = await import('../src/lib/server/ai/connector-writes.ts');
const { openPermitCall, closePermitCall } = await import('../src/lib/server/ai/permits.ts');

async function fixture() {
  const { id: chat } = await createChat({});
  const db = (await memory()).db;
  async function line() {
    const id = randomUUID();
    await db.query(
      "insert into chat_messages(id,chat_id,role,text) values ($1,$2,'you','Share the plan')",
      [id, chat]
    );
    return id;
  }
  const original = await line();
  const messages: string[] = [];
  const report = writeReport();
  const turn = (id = original, question = 'Share the plan') => {
    const call = openPermitCall(
      {
        chat,
        scope: 'chat:' + chat,
        line: id,
        question,
        where: 'Chat',
        confirmed: report.confirmed,
        blocked: report.blocked,
        decision: (text) => messages.push(text)
      },
      [],
      true
    );
    const guard = connectorWrites(call)!;
    return { ...guard, close: () => closePermitCall(call) };
  };
  return { db, chat, turn, line, messages, report };
}

const comment = { issueId: 'TEST-7', body: 'Meet at the east gate.' };
test('a duplicate notice preserves another confirmed action without using the AI reply', async () => {
  const { turn, report } = await fixture();
  const current = turn();
  const ref = randomUUID();
  assert.ok(await current.begin('one', 'profile', 'save_comment', comment, true));
  await current.complete('one', true, { structuredContent: { id: ref } });
  assert.equal(report.summary(), '');
  assert.ok(
    await current.begin(
      'two',
      'slack',
      'slack_send_message',
      { channel: 'test' },
      false,
      undefined,
      true
    )
  );
  await current.complete('two', false, null);
  assert.equal(
    await current.begin(
      'three',
      'slack',
      'slack_send_message',
      { channel: 'test' },
      false,
      undefined,
      true
    ),
    false
  );
  assert.match(report.summary(), /may already/);
  assert.ok(report.summary().includes('Linear confirmed the comment (' + ref + ')'));
  assert.doesNotMatch(report.summary(), /Slack confirmed/);
  current.close();
});

test('repeated Slack reads stay fresh and sends remain protected', async () => {
  const { turn, messages } = await fixture();
  const current = turn();
  const check = (id: string, tool: string, slack = true) =>
    current.begin(id, 'profile', tool, { channel: 'test' }, false, undefined, slack);
  for (const tool of [
    'slack_list_user_channels',
    'slack_search_public_and_private',
    'slack_read_thread'
  ]) {
    assert.ok(await check('a', tool));
    assert.ok(await check('b', tool));
  }
  current.finish();
  assert.deepEqual(messages, []);
  for (const tool of ['slack_send_message', 'slack_read_thread_and_send']) {
    assert.ok(await check('one-' + tool, tool));
    assert.equal(await check('two-' + tool, tool), false);
  }
  assert.ok(await check('other', 'slack_read_thread', false));
  assert.equal(await check('other2', 'slack_read_thread', false), false);
  current.close();
});

test('a write denied before dispatch can be retried, a lost reply cannot', async () => {
  const { turn, messages } = await fixture();
  const current = turn();
  const send = (id: string) => current.begin(id, 'profile', 'save_comment', comment, true);
  assert.ok(await send('a'));
  await current.cancel('a');
  assert.ok(await send('b'));
  await current.complete('b', false, null);
  await current.cancel('b');
  assert.equal(await send('c'), false);
  assert.match(messages[0], /may already/);
  current.close();
});

test('lost comment reply, fresh driver and Run again leave one write', async () => {
  const { turn, line, messages, chat, db } = await fixture();
  const commits: unknown[] = [];
  const first = turn();
  if (await first.begin('a', 'profile', 'save_comment', comment, true))
    commits.push({ id: randomUUID(), body: comment.body, createdAt: new Date().toISOString() });
  first.close(); // The service committed but the process stopped before hearing the reply.
  const retry = turn();
  const again = turn(await line());
  let checks = 0;
  const read = async (tool: string, query: Record<string, unknown>) => {
    assert.equal(tool, 'list_comments');
    assert.equal(query.issueId, comment.issueId);
    checks++;
    return { content: [{ type: 'text', text: JSON.stringify({ comments: commits }) }] };
  };
  for (const current of [retry, again]) {
    if (
      await current.begin(
        'b',
        'profile',
        'save_comment',
        { body: comment.body, issueId: comment.issueId },
        true,
        read
      )
    )
      commits.push({});
    current.close();
  }
  assert.equal(commits.length, 1);
  assert.equal(checks, 2);
  assert.ok(messages.every((s) => s.includes('matching comment')));
  assert.equal(JSON.stringify(await getChat(chat)).includes('connectorWrites'), false);
  const evidence = await db.query('select trail from chat_messages where chat_id=$1', [chat]);
  assert.doesNotMatch(JSON.stringify(evidence.rows), /east gate|TEST-7|profile/);
});

test('parallel dispatch claims are atomic and a confirmed write survives a regenerated prompt', async () => {
  const { turn, line, messages } = await fixture();
  const first = turn(),
    second = turn(await line());
  const args = { title: 'Garden event', team: 'Garden' };
  const allowed = await Promise.all(
    [first, second].map((w) => w.begin('a', 'profile', 'save_issue', args, true))
  );
  assert.equal(allowed.filter(Boolean).length, 1);
  await (allowed[0] ? first : second).complete('a', true, {
    structuredContent: { id: 'GARDEN-13' }
  });
  first.close();
  second.close();
  const after = turn();
  assert.equal(
    await after.begin('b', 'profile', 'save_issue', { ...args, title: 'The garden event' }, true),
    false
  );
  assert.match(messages.at(-1)!, /confirmed.*GARDEN-13/);
  assert.equal(await after.begin('c', 'other-profile', 'save_issue', args, true), true);
  assert.equal(await after.begin('d', 'profile', 'list_issues', {}, true), true);
  assert.equal(await after.begin('e', 'profile', 'list_issues', {}, true), true);
  after.close();
});

test('no match, several matches, or an unavailable lookup never authorizes a second issue', async () => {
  const { turn, messages } = await fixture();
  const guard = turn();
  const args = { title: 'Garden event', team: 'Garden', project: 'Community', milestone: 'April' };
  assert.ok(await guard.begin('1', 'profile', 'save_issue', args, true));
  await guard.complete('1', false, null);
  const issue = {
    ...args,
    id: 'GARDEN-22',
    projectMilestone: { name: 'April' },
    createdAt: new Date().toISOString()
  };
  for (const result of [[], [issue, issue], [{ ...issue, project: 'Wrong' }], null]) {
    const allowed = await guard.begin('2', 'profile', 'save_issue', args, true, async () => {
      if (!result) throw Error('timeout');
      return { structuredContent: { issues: result } };
    });
    assert.equal(allowed, false);
    assert.match(messages.at(-1)!, /may already/);
  }
  assert.equal(
    await guard.begin('3', 'profile', 'save_issue', args, true, async () => ({
      structuredContent: { issues: [issue] }
    })),
    false
  );
  assert.match(messages.at(-1)!, /matching issue.*GARDEN-22/);
  guard.close();
});

test('a missing line fails closed, and distinct actions and chats remain independent', async () => {
  const { turn, messages, line } = await fixture();
  const missing = turn(randomUUID());
  assert.equal(await missing.begin('a', 'profile', 'post_message', {}, false), false);
  assert.match(messages.at(-1)!, /stopped before/);
  missing.close();
  const a = turn();
  assert.equal(await a.begin('a', 'profile', 'save_comment', comment, true), true);
  assert.equal(
    await a.begin('b', 'profile', 'save_comment', { ...comment, issueId: 'TEST-8' }, true),
    true
  );
  const fresh = turn(await line(), 'Share the new plan');
  assert.equal(
    await fresh.begin(
      'c',
      'profile',
      'save_comment',
      { ...comment, body: 'A different update.' },
      true
    ),
    true
  );
  const other = (await fixture()).turn();
  assert.ok(await other.begin('d', 'profile', 'save_comment', comment, true));
  a.close();
  fresh.close();
  other.close();
});

test('an unacknowledged transfer stays protected, including a fresh driver after a timeout', async () => {
  const { turn, line, messages } = await fixture();
  const current = turn();
  const args = { issueId: 'GARDEN-7', fileDigest: 'simulated file hash' };
  assert.equal(await current.begin('file', 'profile', 'upload', args, true), true);
  current.finish();
  assert.match(messages.at(-1)!, /couldn’t confirm/);
  current.close();
  const next = turn(await line());
  assert.equal(await next.begin('file', 'profile', 'upload', args, true), false);
  assert.equal(
    await next.begin('file2', 'profile', 'upload', { ...args, fileDigest: 'another file' }, true),
    true
  );
  next.close();
});

test('a deliberate later edit can restore a value but a replay cannot', async () => {
  const { turn, line } = await fixture();
  const args = { id: 'GARDEN-7', state: 'Ready' };
  const first = turn();
  assert.ok(await first.begin('first', 'profile', 'save_issue', args, true));
  await first.complete('first', true, { id: 'GARDEN-7' });
  first.close();
  const retry = turn(await line());
  assert.equal(await retry.begin('retry', 'profile', 'save_issue', args, true), false);
  retry.close();
  const restore = turn(await line(), 'Move it back to Ready');
  assert.ok(await restore.begin('restore', 'profile', 'save_issue', args, true));
  restore.close();
});
