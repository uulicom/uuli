import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('google-approval', { scan: true });
const endpoint = 'https://gmailmcp.googleapis.com/mcp/v1';
const state = 'opaque-confirmation-state';
const token = 'example' + '-credential';
const requests: { method: string; params: Record<string, unknown>; headers: Headers }[] = [];
const preview = 'Review the delivery to pear@example.test';
function challenge(choices = ['ALLOW_ONCE', 'ALLOW_TOOL_ALWAYS', 'DENY_ONCE']) {
  return {
    resultType: 'input_required',
    requestState: state,
    inputRequests: {
      approval_choice: {
        method: 'elicitation/create',
        params: {
          mode: 'form',
          message: preview + ' ' + token,
          requestedSchema: {
            type: 'object',
            required: ['approval_choice'],
            properties: {
              approval_choice: { type: 'string', title: 'Allow this delivery?', enum: choices }
            }
          }
        }
      }
    }
  };
}
let reply: unknown;
const fetchGoogle: typeof fetch = async (input, init) => {
  const request = new Request(input, init);
  assert.equal(request.url, endpoint);
  const { method, id, params } = await request.json();
  requests.push({ method, params, headers: request.headers });
  const result =
    method === 'tools/list'
      ? {
          tools: ['send_message', 'reply', 'create_draft'].map((name) => ({
            name,
            inputSchema: { type: 'object' }
          }))
        }
      : reply;
  return Response.json({ jsonrpc: '2.0', id, result });
};
mock.module('#lib/server/ai/connection-request.ts', { exports: { checkedFetch: fetchGoogle } });
const { memory } = await import('@uuli/memory');
const { add, remove, save } = await import('#lib/server/connections/store.ts');
const { run, shutdown } = await import('#lib/server/connections/hub.ts');
const { dispatch, resolveConnections } = await import('#lib/server/connections/gateway.ts');
const { openTurn, closeTurn } = await import('#lib/server/live/turn.ts');
const { permitAsks, answerPermit } = await import('#lib/server/ai/permits.ts');

async function card() {
  for (let i = 0; i < 200 && !permitAsks().length; i++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  const [ask] = permitAsks();
  assert.ok(ask);
  return ask;
}

test('Google approval stays local and applies only to the reviewed request', async (t) => {
  const mem = await memory();
  const access = { aiReadsText: true, liveReads: true, sources: {}, folders: [] };
  await mem.setSetting('access', access);
  const id = await add({
    kind: 'gmail',
    label: 'Mail',
    slug: 'mail',
    description: 'Mail',
    config: { url: endpoint, auth: 'oauth' },
    secrets: {}
  });
  t.after(async () => {
    await shutdown();
    await remove(id);
  });
  await save(id, { values: {}, tokens: { access_token: token, token_type: 'Bearer' } });
  await mem.db.query("insert into chat_folders(id,name) values ('orchard','Orchard')");
  await mem.db.query("insert into chats(id,title,folder_id) values ('fruit','Fruit','orchard')");
  const grant = (level: string) =>
    mem.setSetting('folder-defaults:orchard', { mcp: { [id]: level } });
  await grant('write');
  await run(id);
  assert.deepEqual(
    requests.map((x) => x.method),
    ['tools/list']
  );
  const turn = openTurn({
    chat: 'fruit',
    agent: { cli: 'codex' },
    access,
    mode: 'ask',
    now: new Date(),
    firstLine: 1
  })!;
  t.after(() => closeTurn(turn));
  turn.connections = await resolveConnections('fruit', 'codex', 'ask');
  const args = { to: ['pear@example.test'], subject: 'Plan', body: 'Meet at noon.' };
  const send = (fields: Record<string, unknown> = args, tool = 'send_message') =>
    dispatch(turn, { connection: 'mail', tool, arguments: fields });
  const done = { resultType: 'complete', content: [{ type: 'text', text: 'sent-123' }] };
  reply = challenge();
  turn.mode = 'plan';
  assert.ok((await send()).refused);
  turn.mode = 'ask';
  const denied = send();
  const decline = await card();
  assert.ok(answerPermit(decline.id, decline.code, false));
  assert.ok((await denied).refused);
  assert.equal(requests.length, 1);
  const first = send();
  const local = await card();
  assert.ok(local.local?.connectionWrite);
  assert.equal(requests.length, 1);
  assert.ok(answerPermit(local.id, local.code, true));
  const google = await card();
  assert.match(google.local!.title, /Google Workspace.*send_message/);
  assert.ok(!google.local?.privatePreview);
  assert.match(JSON.stringify(google.fields), /pear@example.test/);
  assert.ok(!JSON.stringify(google).includes(token));
  assert.ok(!JSON.stringify(google).includes(state));
  reply = done;
  assert.ok(answerPermit(google.id, google.code, true));
  const result = await first;
  assert.equal(result.actionOutcome, 'changed');
  assert.match(JSON.stringify(result), /sent-123/);
  assert.ok(!JSON.stringify(result).includes(state));
  assert.deepEqual(
    requests.map((x) => x.method),
    ['tools/list', 'tools/call', 'tools/call']
  );
  for (const { params, headers } of requests) {
    assert.equal(headers.get('mcp-protocol-version'), '2026-07-28');
    assert.equal(headers.get('mcp-session-id'), null);
    assert.equal(headers.get('authorization'), 'Bearer ' + token);
    assert.deepEqual(
      (params._meta as Record<string, unknown>)['io.modelcontextprotocol/clientCapabilities'],
      { elicitation: { form: {} } }
    );
  }
  const initial = requests[1].params;
  assert.deepEqual(initial.arguments, args);
  assert.deepEqual(requests[2].params, {
    ...initial,
    requestState: state,
    inputResponses: {
      approval_choice: { action: 'accept', content: { approval_choice: 'ALLOW_ONCE' } }
    }
  });
  const rows = await mem.egress({ limit: 10 });
  assert.equal(rows.filter((r) => r.purpose === 'service-request').length, 3);
  assert.ok(!JSON.stringify(rows).includes(state));

  for (const [name, fields] of [
    ['reply', { messageId: 'mail-1', body: 'Yes' }],
    ['send_message', { draftId: 'd1' }],
    ['create_draft', args]
  ] as const) {
    const action = send(fields, name);
    const ask = await card();
    assert.ok(answerPermit(ask.id, ask.code, true));
    assert.equal((await action).actionOutcome, 'changed');
    assert.equal(requests.at(-1)?.params.name, name);
    assert.deepEqual(requests.at(-1)?.params.arguments, fields);
    assert.ok(!requests.at(-1)?.params.inputResponses);
  }
  // Remembering a Uuli permission never answers a Google challenge.
  const remember = send();
  const saved = await card();
  assert.ok(answerPermit(saved.id, saved.code, true, undefined, undefined, 'session'));
  assert.equal((await remember).actionOutcome, 'changed');
  for (const scenario of ['decline', 'invalid', 'repeat', 'revoked']) {
    reply = scenario === 'invalid' ? challenge(['ALLOW_TOOL_ALWAYS']) : challenge();
    const pending = send();
    if (scenario === 'invalid') {
      assert.ok((await pending).failed);
      continue;
    }
    const review = await card();
    assert.match(review.local!.title, /Google Workspace/);
    const count: number = requests.length;
    if (scenario === 'revoked') await grant('read');
    if (scenario === 'decline') reply = { resultType: 'complete', isError: true, content: [] };
    assert.ok(answerPermit(review.id, review.code, scenario !== 'decline'));
    const outcome = await pending;
    assert.ok(outcome.refused || outcome.failed);
    assert.ok(!outcome.actionOutcome);
    assert.equal(requests.length, count + (scenario === 'revoked' ? 0 : 1));
    if (scenario === 'decline')
      assert.deepEqual(requests.at(-1)?.params.inputResponses, {
        approval_choice: { action: 'decline' }
      });
  }
});
