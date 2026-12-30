import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHmac, randomUUID } from 'node:crypto';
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

test('a namespaced generation can be polled repeatedly but cannot be submitted twice', async () => {
  for (const prefix of ['film.', 'animation_studio.']) {
    const { turn, report } = await fixture();
    const guard = turn();
    const run = async (id: string, tool: string, args: Record<string, unknown>) => {
      const allowed = await guard.begin(
        id,
        'profile',
        prefix + tool,
        args,
        false,
        undefined,
        false,
        true
      );
      if (allowed) await guard.complete(id, true, {});
      return allowed;
    };
    const args = { prompt: 'A leaf in a breeze' };
    assert.ok(await run('1', 'whoami', {}));
    assert.ok(await run('2', 'get_model', { model: 'test' }));
    assert.ok(await run('3', 'generate_video', args));
    assert.ok(await run('4', 'get_task', { id: 'task1' }));
    assert.ok(await run('5', 'get_task', { id: 'task1' }));
    assert.equal(report.summary(), '');
    assert.equal(await run('6', 'generate_video', args), false);
    assert.match(report.summary(), /already confirmed/);
    assert.equal(report.summary().match(/service confirmed a change/g)?.length, 1);
    assert.ok(await run('7', 'get_or_create_task', { id: 'task1' }));
    assert.equal(await run('8', 'get_or_create_task', { id: 'task1' }), false);
    guard.close();
  }
});

test('hosted inbox lookups can repeat after errors without false write receipts', async () => {
  const { turn, report } = await fixture();
  const guard = turn();
  const begin = (id: string, tool: string, hosted = true) =>
    guard.begin(id, 'profile', tool, { query: 'inboxes' }, false, undefined, false, hosted);
  for (const tool of [
    'mail.search_email_ids',
    'mail.batch_read_email',
    'chat.search_messages',
    'chat.slack_read_thread',
    'calendar.list_events',
    'demo.get_status'
  ]) {
    assert.ok(await begin('one', tool));
    await guard.complete('one', false, {});
    for (const id of ['two', 'three']) {
      assert.ok(await begin(id, tool));
      await guard.complete(id, true, {});
    }
  }
  assert.equal(report.summary(), '');
  for (const tool of [
    'mail.send_message',
    'chat.search_and_post',
    'mail.get_or_create_draft',
    'mail.read_and_mark_seen',
    'demo.unknown',
    'other.nested.get_task'
  ]) {
    assert.ok(await begin('first', tool));
    await guard.complete('first', true, {});
    assert.equal(await begin('again', tool), false);
  }
  assert.ok(await begin('foreign', 'other.get_status', false));
  await guard.complete('foreign', true, {});
  assert.equal(await begin('foreign2', 'other.get_status', false), false);
  guard.close();
});

for (const tool of ['calendar.delete_event', 'calendar.update_event']) {
  test(tool + ' claims distinct events concurrently without exposing the targets', async () => {
    const { turn, report, db, chat, messages } = await fixture();
    const guard = turn();
    const ids = ['ev-1', 'ev-2', 'ev-3'];
    const begin = (id: string, event_id: string) =>
      guard.begin(
        id,
        'profile',
        tool,
        { calendar_id: 'private-calendar', event_id, title: 'Private meeting' },
        false,
        undefined,
        false,
        true
      );
    assert.deepEqual(await Promise.all(ids.map((id) => begin(id, id))), [true, true, true]);
    assert.equal(report.summary(), '');
    assert.equal(await begin('duplicate', 'ev-2'), false);
    assert.match(messages.at(-1)!, /This change may already have gone through/);
    for (const id of ids) await guard.complete(id, true, {});
    guard.close();
    const { rows } = await db.query<{ receipts: Record<string, unknown> }>(
      "select trail->'connectorWrites' as receipts from chat_messages where chat_id=$1",
      [chat]
    );
    assert.equal(Object.keys(rows[0].receipts).length, 3);
    assert.doesNotMatch(JSON.stringify(rows), /ev-[123]|private-calendar|Private meeting/);
  });
}

test('connector IDs distinguish targets while retries ignore spelling, request metadata and bodies', async () => {
  for (const [one, same, other] of [
    [{ eventId: 'a' }, { event_id: 'a' }, { eventId: 'b' }],
    [{ message_id: 'a' }, { message_id: 'a' }, { message_id: 'b' }],
    [{ thread_id: 'a' }, { thread_id: 'a' }, { thread_id: 'b' }],
    [{ record_id: 1 }, { recordId: 1 }, { record_id: 2 }],
    [
      { event: { id: 'a', title: 'One' } },
      { event: { id: 'a', title: 'Two' } },
      { event: { id: 'b' } }
    ],
    [{ item: { id: 1 } }, { item: { id: 1 } }, { item: { id: 2 } }],
    [{ record: { id: 1 } }, { record: { id: 1 } }, { record: { id: 2 } }],
    [{ event_ids: ['a', 'b'] }, { eventIds: ['b', 'a'] }, { event_ids: ['a', 'c'] }],
    [{ ids: [1, 2] }, { ids: [2, 1] }, { ids: [1, 3] }]
  ]) {
    const { turn, messages } = await fixture();
    const first = turn();
    assert.ok(
      await first.begin(
        'a',
        'profile',
        'delete_item',
        { ...one, request_id: 'one', idempotency_key: 'first' },
        false
      )
    );
    await first.complete('a', false, null);
    first.close();
    const retry = turn();
    assert.equal(
      await retry.begin(
        'retry',
        'profile',
        'delete_item',
        {
          request_id: 'two',
          idempotency_key: 'second',
          traceId: 'trace',
          clientMutationId: 'changed',
          ...same
        },
        false
      ),
      false
    );
    assert.match(messages.at(-1)!, /This change may already have gone through/);
    assert.ok(await retry.begin('b', 'profile', 'delete_item', other, false));
    retry.close();
  }
});

test('request metadata cannot replay a confirmed edit but a later instruction can restore it', async () => {
  const { turn, line } = await fixture();
  const args = { event_id: 'ev-1', status: 'yes' };
  const first = turn();
  assert.ok(
    await first.begin(
      'one',
      'profile',
      'calendar.rsvp_event',
      { ...args, request_id: 'one', idempotency_key: 'first' },
      false
    )
  );
  await first.complete('one', true, {});
  assert.equal(
    await first.begin(
      'two',
      'profile',
      'calendar.rsvp_event',
      { ...args, request_id: 'two', idempotency_key: 'second' },
      false
    ),
    false
  );
  first.close();
  const restore = turn(await line(), 'Please accept the invitation again');
  assert.ok(await restore.begin('restore', 'profile', 'calendar.rsvp_event', args, false));
  restore.close();
});

test('a regenerated edit cannot repeat an uncertain write on the same target', async () => {
  const { turn, line, messages } = await fixture();
  const first = turn();
  const args = { calendar_id: 'work', event_id: 'ev-1', title: 'Review' };
  assert.ok(await first.begin('one', 'profile', 'calendar.update_event', args, false));
  first.finish();
  first.close();
  const retry = turn(await line());
  assert.equal(
    await retry.begin(
      'two',
      'profile',
      'calendar.update_event',
      {
        eventId: 'ev-1',
        calendarId: 'work',
        title: 'Team review',
        requestId: 'new'
      },
      false
    ),
    false
  );
  assert.match(messages.at(-1)!, /This change may already have gone through/);
  assert.ok(
    await retry.begin(
      'three',
      'profile',
      'calendar.update_event',
      {
        ...args,
        calendar_id: 'home'
      },
      false
    )
  );
  retry.close();
});

test('exact pre-upgrade writes with request metadata stay protected without blocking other events', async () => {
  const { turn, chat, db, messages } = await fixture();
  const digest = (value: unknown) =>
    createHmac('sha256', chat).update(JSON.stringify(value)).digest('hex');
  const args = { event_id: 'ev-1', request_id: 'request' };
  const old = {
    attempt: randomUUID(),
    action: digest(['profile', 'calendar.delete_event']),
    payload: digest(args),
    target: digest(Array(6).fill(null)),
    prompt: digest('Share the plan'),
    at: Date.now()
  };
  await db.query('update chat_messages set trail=$2::jsonb where chat_id=$1', [
    chat,
    JSON.stringify({ connectorWrites: { [randomUUID()]: old } })
  ]);
  const guard = turn();
  assert.equal(await guard.begin('retry', 'profile', 'calendar.delete_event', args, false), false);
  assert.match(messages.at(-1)!, /This change may already have gone through/);
  assert.ok(
    await guard.begin(
      'different',
      'profile',
      'calendar.delete_event',
      { ...args, event_id: 'ev-2' },
      false
    )
  );
  guard.close();
});

const dinners = ['Sopra', 'Cabin', 'The Woods'].map((summary, i) => ({
  calendar_id: 'chef@example.test',
  summary,
  start: '2030-01-0' + (i + 1) + 'T18:00:00Z'
}));

type Guard = ReturnType<Awaited<ReturnType<typeof fixture>>['turn']>;
const dinner = (guard: Guard, id: string, index: number) =>
  guard.begin(
    id,
    'profile',
    'calendar.create_event',
    dinners[index],
    false,
    undefined,
    false,
    true
  );

for (const parallel of [true, false]) {
  test(
    'same calendar accepts three dinners ' + (parallel ? 'in parallel' : 'sequentially'),
    async () => {
      const { turn, messages } = await fixture();
      const guard = turn();
      if (parallel) {
        assert.deepEqual(await Promise.all(dinners.map((_, i) => dinner(guard, String(i), i))), [
          true,
          true,
          true
        ]);
        assert.equal(await dinner(guard, 'repeat', 0), false);
        assert.match(messages.at(-1)!, /duplicate.*may already/);
      }
      for (let i = 0; i < dinners.length; i++) {
        if (!parallel) assert.ok(await dinner(guard, String(i), i));
        await guard.complete(String(i), true, {});
      }
      assert.equal(await dinner(guard, 'repeat', 1), false);
      assert.match(messages.at(-1)!, /duplicate.*already confirmed/);
      guard.close();
    }
  );
}

for (const restart of [false, true]) {
  test(
    'an uncertain dinner protects only itself after ' + (restart ? 'a retry' : 'a question'),
    async () => {
      const { turn } = await fixture();
      const first = turn();
      assert.ok(await dinner(first, 'first', 0));
      await first.complete('first', false, null);
      if (restart) first.close();
      const next = restart ? turn() : first;
      assert.ok(await dinner(next, 'second', 1));
      assert.ok(await dinner(next, 'third', 2));
      assert.equal(await dinner(next, 'repeat', 0), false);
      next.close();
    }
  );
}

test('create operations share containers but keep record and delivery protections', async () => {
  const { turn } = await fixture();
  const guard = turn();
  for (const [tool, args] of Object.entries({
    create_event: { calendarId: 'a' },
    add_event: {},
    insert_event: { calendar_id: 'a' },
    batch_create_events: { calendar_id: 'a' },
    create_task: { project_id: 1, teamId: 2 },
    add_row: { database_id: 1, workspace_id: 2 },
    insert_card: { board_id: 1, list_id: 2 },
    create_file: { folder_id: 1 },
    add_message: { channel: 'test' }
  })) {
    const begin = (title: string, request_id: string) =>
      guard.begin(tool + request_id, 'profile', tool, { ...args, title, request_id }, false);
    assert.ok(await begin('One', 'a'), tool);
    assert.ok(await begin('Two', 'b'), tool);
    assert.equal(await begin('One', 'c'), false, tool);
  }
  for (const [i, record] of [
    { id: 'a' },
    { event_id: 'a' },
    { issueId: 'a' },
    { message_id: 'a' },
    { record_id: 'a' },
    { comment_id: 'a' },
    { event: { id: 'a' } },
    { unknown_id: 1 },
    { events: [{ id: 'a' }] }
  ].entries()) {
    const add = (title: string) =>
      guard.begin(
        String(i) + title,
        'connection' + i,
        'create_event',
        { calendar_id: 'test', ...record, title },
        false
      );
    assert.ok(await add('One'));
    assert.equal(await add('Two'), false);
  }
  for (const tool of ['update', 'delete', 'rsvp', 'patch', 'remove', 'edit']) {
    const change = (title: string) =>
      guard.begin(
        tool + title,
        'profile',
        'calendar.' + tool + '_event',
        { event_id: 'a', calendar_id: 'test', title },
        false
      );
    assert.ok(await change('One'));
    assert.equal(await change('Two'), false);
  }
  guard.close();
});

test('only explicit pre-execution rejections release the claim and clear history', async () => {
  const { turn, chat, db } = await fixture();
  const guard = turn();
  for (const result of [
    { isError: true, content: [{ type: 'text', text: 'Input validation error: missing start' }] },
    { is_error: true, structuredContent: { error: { code: -32602 } } },
    {
      isError: true,
      content: [{ type: 'text', text: '{"error":{"code":400,"message":"Bad Request"}}' }]
    },
    { isError: true, statusCode: 422 },
    { isError: true, structuredContent: { error: { code: 'INVALID_ARGUMENT' } } },
    { isError: true, content: [{ type: 'text', text: 'HTTP 403 Forbidden' }] }
  ]) {
    assert.ok(await dinner(guard, 'one', 0));
    await guard.complete('one', false, result);
    const { rows } = await db.query(
      "select trail->'connectorWrites' as receipts from chat_messages where chat_id=$1",
      [chat]
    );
    assert.deepEqual(rows[0].receipts, {});
  }
  assert.ok(await dinner(guard, 'one', 0));
  await guard.complete('one', true, { content: [{ type: 'text', text: 'HTTP 400' }] });
  assert.equal(await dinner(guard, 'again', 0), false);
  guard.close();
});

test('lost replies and ambiguous service errors still protect the exact dinner', async () => {
  const { turn } = await fixture();
  const guard = turn();
  for (const [i, result] of [
    null,
    {},
    { isError: true },
    { status: 400 },
    { isError: true, status: 408 },
    { isError: true, status: 503, message: 'Validation failed' },
    { isError: true, content: 'Connection lost' },
    { isError: true, content: 'HTTP 500' },
    { isError: true, content: 'HTTP 400: upstream timeout' },
    { isError: true, content: 'Could not verify the event after saving: HTTP 400' }
  ].entries()) {
    const create = (id: string) =>
      guard.begin(id + i, 'profile' + i, 'create_event', dinners[0], false);
    assert.ok(await create('one'));
    await guard.complete('one' + i, false, result);
    assert.equal(await create('again'), false);
  }
  guard.close();
});

test('multi-action tools require an explicit create action and no record ID', async () => {
  const { turn } = await fixture();
  const guard = turn();
  for (const tool of ['manage_event', 'service.manage_item']) {
    const create = (i: number) =>
      guard.begin(tool + i, 'profile', tool, { action: 'create', ...dinners[i] }, false);
    assert.deepEqual(await Promise.all(dinners.map((_, i) => create(i))), [true, true, true]);
    assert.equal(await create(0), false);
    for (const action of ['update', 'delete', 'rsvp', 'move', 'create', 'unknown']) {
      const change = (title: string) =>
        guard.begin(
          tool + action + title,
          action,
          tool,
          {
            action,
            title,
            calendar_id: 'primary',
            ...(action === 'unknown' ? {} : { event_id: 'a' })
          },
          false
        );
      assert.ok(await change('one'));
      assert.equal(await change('two'), false);
    }
  }
  guard.close();
});

test('a new send to the same recipient needs fresh review after a repeated prompt', async () => {
  const { turn, line, messages } = await fixture();
  let reviews = 0;
  const send = (attempt: ReturnType<typeof turn>, body: string, yes = true) =>
    attempt.begin(
      'send',
      'profile',
      'mail.send_message',
      { to: ['pat@example.test'], body },
      false,
      undefined,
      false,
      true,
      async () => {
        reviews++;
        return yes;
      }
    );
  const original = turn();
  assert.ok(await send(original, 'One'));
  await original.complete('send', true, {});
  original.close();
  const retry = turn();
  assert.equal(await send(retry, 'Two'), false);
  retry.close();
  const next = turn(await line());
  assert.equal(await send(next, 'One'), false);
  assert.equal(reviews, 0);
  assert.equal(await send(next, 'Two', false), false);
  assert.equal(reviews, 1);
  next.close();
  const fresh = turn(await line());
  assert.ok(await send(fresh, 'Two'));
  assert.equal(reviews, 2);
  await fresh.complete('send', false, null);
  fresh.close();
  const later = turn(await line());
  assert.equal(await send(later, 'Three'), false);
  assert.equal(reviews, 2);
  assert.match(messages.at(-1)!, /may already/);
  later.close();
});

for (const tool of [
  'gcal_create_event',
  'google_calendar_create_event',
  'gmail_create_draft',
  'save_issue'
])
  test(tool + ' allows distinct creates but blocks a replay', async () => {
    const { turn } = await fixture();
    const guard = turn();
    const begin = (id: string, title: string) =>
      guard.begin(
        id,
        'fixture',
        tool,
        tool === 'save_issue' ? { team: 'Garden', title } : { calendar_id: 'primary', title },
        tool === 'save_issue'
      );
    assert.ok(await begin('a', 'Plant'));
    assert.ok(await begin('b', 'Harvest'));
    assert.equal(await begin('c', 'Plant'), false);
    guard.close();
  });
test('Slack asks before another message to the same channel', async () => {
  const { turn, line } = await fixture();
  const first = turn();
  assert.ok(
    await first.begin(
      'a',
      'garden',
      'slack_send_message',
      { channel: 'plan', text: 'Plant' },
      false,
      undefined,
      true
    )
  );
  await first.complete('a', true, {});
  first.close();
  const next = turn(await line());
  let reviewed = false;
  assert.ok(
    await next.begin(
      'b',
      'garden',
      'slack_send_message',
      { channel: 'plan', text: 'Harvest' },
      false,
      undefined,
      true,
      false,
      async () => (reviewed = true)
    )
  );
  assert.ok(reviewed);
  next.close();
});
