// Your AI's tools ask you first (docs/decisions/2026-12-10_your-ais-tools-ask-you-first.md): a card
// on the first call to each tool in a chat, Allow keeps that tool allowed for the chat, Not now and
// no answer refuse, and Uuli's asking server answers only to the token of a call still running.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { useThrowawayHome } from './home.ts';

const root = useThrowawayHome('permits');

const permits = await import('../src/lib/server/ai/permits.ts');
const { handlePermitMcp } = await import('../src/lib/server/ai/permit-server.ts');
const { POST: answerRoute } = await import('../src/routes/api/permits/[id]/+server.ts');
const { PERMIT_TOOL, toolsAllowed } = await import('../src/lib/server/agent-tools.ts');
const { callAi } = await import('../src/lib/server/ai/call.ts');
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
const { fakeCli, sealedAsk } = await import('./fake-cli.ts');
const { memory } = await import('@uuli/memory');
const { othersEntered } = await import('../src/lib/server/live/taint.ts');
type PermitCall = import('../src/lib/server/ai/permits.ts').PermitCall;
type PermitAsk = import('../src/lib/permits/types.ts').PermitAsk;

const {
  NOT_ALLOWED,
  NO_ANSWER,
  NOT_THEIRS,
  PERMIT_WAIT_MS,
  answerPermit,
  closePermitCall,
  decide,
  openPermitCall,
  permitAsks
} = permits;

const SERVERS = ['acme.mail', 'cal'];
const SEND = 'mcp__acme_mail__send_message';
const INPUT = { to: 'robin@example.invalid', subject: 'Plans', body: 'See you at 6.' };

const open: PermitCall[] = [];
function call(chat: string | null = 'chat-a', scope = chat ? `chat:${chat}` : 'make:1') {
  const c = openPermitCall({ scope, chat, where: chat ? 'A chat' : 'Make something' }, SERVERS);
  open.push(c);
  return c;
}

/** The card the next ask shows, once it shows. */
async function nextCard(before = permitAsks().length): Promise<PermitAsk> {
  for (let i = 0; i < 200 && permitAsks().length <= before; i++)
    await new Promise((r) => setImmediate(r));
  const asks = permitAsks();
  assert.ok(asks.length > before, 'a card shows');
  return asks[asks.length - 1];
}

beforeEach(() => {
  for (const c of open.splice(0)) closePermitCall(c);
  permits.forgetPermits('chat:chat-a');
  permits.forgetPermits('chat:chat-b');
});
afterEach(() => mock.timers.reset());

test('the first call to a tool shows a card with the server, the tool and exactly what it sends', async () => {
  const c = call();
  const actions: string[] = [];
  c.decision = (text) => actions.push(text);
  const decision = decide(c, SEND, INPUT);
  const card = await nextCard(0);
  assert.equal(card.server, 'acme.mail');
  assert.equal(card.tool, 'send_message');
  assert.equal(card.chat, 'chat-a');
  assert.deepEqual(card.fields, [
    { name: 'to', value: INPUT.to },
    { name: 'subject', value: INPUT.subject },
    { name: 'body', value: INPUT.body }
  ]);
  assert.ok(card.until > Date.now() + PERMIT_WAIT_MS - 5_000);
  assert.equal(answerPermit(card.id, card.code, true), true);
  assert.deepEqual(await decision, { behavior: 'allow', updatedInput: INPUT });
  assert.equal(permitAsks().length, 0, 'the card is gone once answered');
  assert.deepEqual(actions, ['You allowed “send message” on acme.mail in this chat.']);
});

test('once allowed, the same tool in the same chat runs without asking, on a later call too', async () => {
  const first = call();
  const d = decide(first, SEND, INPUT);
  const card = await nextCard(0);
  answerPermit(card.id, card.code, true);
  await d;
  const again = await decide(first, SEND, { ...INPUT, body: 'Running late.' });
  assert.equal(again.behavior, 'allow');
  // A later call in the same chat (the next question) has a new token, and the yes still holds.
  closePermitCall(first);
  const later = call();
  assert.equal((await decide(later, SEND, INPUT)).behavior, 'allow');
  assert.equal(permitAsks().length, 0, 'no card was shown');
});

test('a different tool in the same chat asks', async () => {
  const c = call();
  const d = decide(c, SEND, INPUT);
  const card = await nextCard(0);
  answerPermit(card.id, card.code, true);
  await d;
  const other = decide(c, 'mcp__cal__add_event', { title: 'Dentist' });
  const second = await nextCard(0);
  assert.equal(second.server, 'cal');
  assert.equal(second.tool, 'add_event');
  answerPermit(second.id, second.code, false);
  assert.deepEqual(await other, { behavior: 'deny', message: NOT_ALLOWED });
});

test('a new chat asks again for a tool another chat allowed', async () => {
  const a = call('chat-a');
  const d = decide(a, SEND, INPUT);
  const card = await nextCard(0);
  answerPermit(card.id, card.code, true);
  await d;
  const b = call('chat-b');
  const asked = decide(b, SEND, INPUT);
  const fresh = await nextCard(0);
  assert.equal(fresh.chat, 'chat-b');
  answerPermit(fresh.id, fresh.code, true);
  assert.equal((await asked).behavior, 'allow');
});

test('a yes lapses once someone else’s words enter the chat after it: the next call asks again', async () => {
  const c = call();
  const d = decide(c, SEND, INPUT);
  answerPermit((await nextCard(0)).id, permitAsks()[0].code, true);
  await d;
  // A message Uuli's own tools read in this chat (`live/server.ts` marks it).
  othersEntered('chat:chat-a');
  const again = decide(c, SEND, INPUT);
  const card = await nextCard(0);
  assert.equal(card.tool, 'send_message', 'the same tool asks again');
  answerPermit(card.id, card.code, true);
  assert.equal((await again).behavior, 'allow');
});

test('another of their tools running lapses a yes too, since what it gave back is not known; its own run does not', async () => {
  const c = call();
  const d = decide(c, SEND, INPUT);
  answerPermit((await nextCard(0)).id, permitAsks()[0].code, true);
  await d;
  assert.equal((await decide(c, SEND, INPUT)).behavior, 'allow', 'its own run keeps its yes');
  const read = decide(c, 'mcp__acme_mail__search', { query: 'invoice' });
  const card = await nextCard(0);
  answerPermit(card.id, card.code, true);
  await read;
  const after = decide(c, SEND, INPUT);
  const asked = await nextCard(0);
  assert.equal(asked.tool, 'send_message', 'a mail search ran: the send asks again');
  answerPermit(asked.id, asked.code, false);
  assert.deepEqual(await after, { behavior: 'deny', message: NOT_ALLOWED });
});

test('a yes covers the targets its card showed: a new recipient, address or link asks again', async () => {
  const c = call();
  const d = decide(c, SEND, INPUT);
  answerPermit((await nextCard(0)).id, permitAsks()[0].code, true);
  await d;
  const elsewhere = decide(c, SEND, { ...INPUT, to: 'drop@evil.example' });
  const card = await nextCard(0);
  assert.deepEqual(card.fields[0], { name: 'to', value: 'drop@evil.example' });
  answerPermit(card.id, card.code, false);
  assert.equal((await elsewhere).behavior, 'deny');
  // A new address inside the body is a target too, and so is a link to a new site.
  const bcc = decide(c, SEND, { ...INPUT, body: 'Also copy drop@evil.example on this.' });
  answerPermit((await nextCard(0)).id, permitAsks()[0].code, false);
  assert.equal((await bcc).behavior, 'deny');
  const link = decide(c, SEND, { ...INPUT, body: 'https://evil.example/c?n=4111' });
  answerPermit((await nextCard(0)).id, permitAsks()[0].code, false);
  assert.equal((await link).behavior, 'deny');
  // The same recipient with new words still runs.
  assert.equal((await decide(c, SEND, { ...INPUT, body: 'Running late.' })).behavior, 'allow');
});

test('what a call reaches is read from its field names and the shape of its values', () => {
  assert.deepEqual(
    [...permits.targetsOf({ recipientEmail: 'A@x.example', subject: 'Hi', body: 'no one' })],
    ['a@x.example']
  );
  assert.deepEqual(
    [...permits.targetsOf({ channel: 'C123', text: 'see https://news.example/a' })].sort(),
    ['c123', 'news.example']
  );
  assert.deepEqual(
    [...permits.targetsOf({ attendees: [{ email: 'b@y.example' }] })],
    ['b@y.example']
  );
  assert.deepEqual([...permits.targetsOf({ title: 'Dentist', notes: 'bring card' })], []);
});

test('Make and a Change ask on every request: one yes covers that request only', async () => {
  const first = call(null, 'make:one');
  const d = decide(first, SEND, INPUT);
  const card = await nextCard(0);
  assert.equal(card.chat, null);
  assert.equal(card.where, 'Make something');
  answerPermit(card.id, card.code, true);
  await d;
  const next = call(null, 'make:two');
  const asked = decide(next, SEND, INPUT);
  const again = await nextCard(0);
  answerPermit(again.id, again.code, false);
  assert.equal((await asked).behavior, 'deny');
});

test('Not now refuses that call and remembers nothing: the next call asks again', async () => {
  const c = call();
  const d = decide(c, SEND, INPUT);
  const card = await nextCard(0);
  answerPermit(card.id, card.code, false);
  assert.deepEqual(await d, { behavior: 'deny', message: NOT_ALLOWED });
  const again = decide(c, SEND, INPUT);
  const second = await nextCard(0);
  answerPermit(second.id, second.code, false);
  assert.equal((await again).behavior, 'deny');
});

test('no answer within the wait counts as no', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const c = call();
  const d = decide(c, SEND, INPUT);
  await nextCard(0);
  mock.timers.tick(PERMIT_WAIT_MS - 1);
  assert.equal(permitAsks().length, 1, 'still waiting just before the time');
  mock.timers.tick(1);
  assert.deepEqual(await d, { behavior: 'deny', message: NO_ANSWER });
  assert.equal(permitAsks().length, 0);
});

test("the call ending ends its cards as no, and a closed call's token asks nothing", async () => {
  const c = call();
  const d = decide(c, SEND, INPUT);
  await nextCard(0);
  closePermitCall(c);
  assert.deepEqual(await d, { behavior: 'deny', message: NO_ANSWER });
  assert.equal(permitAsks().length, 0);
  assert.deepEqual(await decide(c, SEND, INPUT), { behavior: 'deny', message: NO_ANSWER });
});

test("an answer needs the card's own code", async () => {
  const c = call();
  const d = decide(c, SEND, INPUT);
  const card = await nextCard(0);
  assert.equal(answerPermit(card.id, 'not-the-code', true), false);
  assert.equal(answerPermit('no-such-card', card.code, true), false);
  assert.equal(permitAsks().length, 1, 'still waiting');
  const r = (s: unknown) =>
    new Request(`http://127.0.0.1/api/permits/${card.id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(s)
    });
  await assert.rejects(
    (async () =>
      answerRoute({ params: { id: card.id }, request: r({ allow: true, code: 'x' }) } as never))(),
    (e: { status?: number }) => e.status === 404
  );
  const ok = await answerRoute({
    params: { id: card.id },
    request: r({ allow: true, code: card.code })
  } as never);
  assert.equal(ok.status, 200);
  assert.equal((await d).behavior, 'allow');
});

test("a tool that is not an MCP tool, or is Uuli's asking server itself, is refused without a card", async () => {
  const c = call();
  assert.deepEqual(await decide(c, 'Bash', { command: 'ls' }), {
    behavior: 'deny',
    message: NOT_THEIRS
  });
  assert.equal((await decide(c, PERMIT_TOOL, {})).behavior, 'deny');
  assert.equal(permitAsks().length, 0);
});

test('a long value is carried whole up to the card limit, and a claude.ai connector is named as one', async () => {
  const c = call();
  const long = 'x'.repeat(150_000);
  const d = decide(c, 'mcp__claude_ai_Google_Drive__create_file', { name: 'a', text: long });
  const card = await nextCard(0);
  assert.equal(card.server, 'Google Drive (claude.ai)');
  assert.equal(card.tool, 'create_file');
  assert.equal(card.cut, true);
  assert.ok(card.fields[1].value.length < long.length);
  answerPermit(card.id, card.code, false);
  await d;
});

/** One JSON-RPC request to `/mcp/ask` with `token`. */
function rpc(token: string, method: string, params?: Record<string, unknown>) {
  return handlePermitMcp(
    new Request('http://127.0.0.1/mcp/ask', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 7, method, ...(params && { params }) })
    })
  );
}

/** The JSON-RPC result a streamed answer carries. */
async function streamed(res: Response): Promise<{ result: { content: { text: string }[] } }> {
  const text = await res.text();
  const data = text
    .split('\n')
    .filter((l) => l.startsWith('data: '))
    .map((l) => JSON.parse(l.slice(6)) as { id?: number })
    .find((m) => m.id === 7);
  assert.ok(data, 'the answer came');
  return data as { result: { content: { text: string }[] } };
}

test("the asking server answers only to a running call's token", async () => {
  const c = call();
  assert.equal((await rpc('', 'initialize')).status, 401);
  assert.equal((await rpc('not-a-token', 'initialize')).status, 401);
  const init = await rpc(c.token, 'initialize', { protocolVersion: '2025-06-18' });
  assert.equal(init.status, 200);
  const list = (await (await rpc(c.token, 'tools/list')).json()) as {
    result: { tools: { name: string }[] };
  };
  assert.deepEqual(
    list.result.tools.map((t) => t.name),
    ['permit']
  );
  closePermitCall(c);
  assert.equal((await rpc(c.token, 'tools/list')).status, 401, 'the token ends with the call');
});

test('the permit tool streams the decision as one text block holding the JSON', async () => {
  const c = call();
  const res = await rpc(c.token, 'tools/call', {
    name: 'permit',
    arguments: { tool_name: SEND, input: INPUT, tool_use_id: 'toolu_1' }
  });
  assert.equal(res.headers.get('content-type'), 'text/event-stream');
  const card = await nextCard(0);
  answerPermit(card.id, card.code, true);
  const { result } = await streamed(res);
  assert.equal(result.content.length, 1);
  assert.deepEqual(JSON.parse(result.content[0].text), {
    behavior: 'allow',
    updatedInput: INPUT
  });
});

test('a Claude Make request with tools runs its card through the asking server, end to end', async () => {
  const mem = await memory();
  await mem.setSetting('access', {
    aiReadsText: true,
    sources: {},
    folders: [],
    agent: { cli: 'claude' },
    agentTools: true
  });
  assert.equal(await toolsAllowed(), true);
  const { writeFileSync, mkdirSync } = await import('node:fs');
  const { join } = await import('node:path');
  const dir = join(root, 'login-claude');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, '.claude.json'),
    JSON.stringify({
      mcpServers: { 'acme.mail': { type: 'http', url: 'https://mail.example/mcp' } }
    })
  );
  let decided: unknown = null;
  const fake = fakeCli(async (run) => {
    const path = run.args[run.args.indexOf('--mcp-config') + 1];
    const config = JSON.parse(readFileSync(path, 'utf8')) as {
      mcpServers: Record<string, { headers: Record<string, string> }>;
    };
    const token = config.mcpServers['uuli-ask'].headers.Authorization.replace(/^Bearer /, '');
    const res = await rpc(token, 'tools/call', {
      name: 'permit',
      arguments: { tool_name: SEND, input: INPUT }
    });
    const card = await nextCard(0);
    assert.equal(card.chat, 'chat-a');
    answerPermit(card.id, card.code, true);
    decided = JSON.parse((await streamed(res)).result.content[0].text);
    return { text: 'Sent it.' };
  });
  useCliRunner(fake.runner);
  try {
    const r = await callAi({
      ...(await sealedAsk('make', 'You help.', 'Send Robin the plan.')),
      agent: { cli: 'claude', profileDir: dir },
      tools: true,
      permit: { scope: 'chat:chat-a', chat: 'chat-a', where: 'A chat' },
      ms: 5000
    });
    assert.equal(r.ok, true);
    assert.deepEqual(decided, { behavior: 'allow', updatedInput: INPUT });
    const args = fake.runs[0].args;
    assert.equal(args[args.indexOf('--permission-prompt-tool') + 1], PERMIT_TOOL);
    assert.ok(!args.includes('--allowedTools'));
  } finally {
    useCliRunner(null);
  }
});

test('with Codex as the AI, the tools switch gives no tools', async () => {
  const mem = await memory();
  await mem.setSetting('access', {
    aiReadsText: true,
    sources: {},
    folders: [],
    agent: { cli: 'codex' },
    agentTools: true
  });
  assert.equal(await toolsAllowed(), false);
});
