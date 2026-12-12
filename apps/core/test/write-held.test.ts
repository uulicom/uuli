// A write tool says it changed something from what it changed, never from what the gate let the
// AI see (a blind run, 8 Dec: a list item the gate held from the AI was added, and the answer said
// it could not add it). Only the secrets check holds a line now. Every item here is made up.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { useThrowawayHome } from './home.ts';
import { ownAxes } from './fake-embed.ts';

useThrowawayHome('write-held', { closeMemory: true });

const { memory } = await import('@uuli/memory');
const { handleLocalMcp, HELD_CHANGE } = await import('../src/lib/server/live/server.ts');
const { closeTurn, openTurn } = await import('../src/lib/server/live/turn.ts');
const { ownWords } = await import('../src/lib/server/chat/own-words.ts');
before(async () => (await import('@uuli/models')).useEmbedder(ownAxes()));
after(async () => (await import('@uuli/models')).useEmbedder(null));

const ACCESS = { sources: {}, folders: [], agent: { cli: 'claude' as const } };
const CHAT = 'chat-shed';
const LINE = 'line-shed';

async function call(token: string, name: string, args: Record<string, unknown>) {
  const res = await handleLocalMcp(
    new Request('http://127.0.0.1/mcp/local', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${token}`,
        'mcp-protocol-version': '2025-06-18'
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args }
      })
    })
  );
  const body = (await res.json()) as {
    result?: { content: { text: string }[]; isError?: boolean };
  };
  assert.ok(body.result, `${name} answered`);
  return { text: body.result.content.map((c) => c.text).join('\n'), error: !!body.result.isError };
}

test('a change whose line the access-code check holds from the AI is done, and the AI is told so', async () => {
  const mem = await memory();
  await mem.setSetting('access', ACCESS);
  await mem.db.query(`insert into chats (id, title) values ($1, 'Shed')`, [CHAT]);
  await mem.db.query(
    `insert into chat_messages (id, chat_id, role, text) values ($1, $2, 'you', 'my words')`,
    [LINE, CHAT]
  );
  // The secrets check holds a code to get in somewhere from the user's AI; the list keeps it.
  const said = 'Put "give Ana the side gate code 2580" on my list for Friday.';
  const turn = openTurn({
    agent: ACCESS.agent,
    access: ACCESS,
    firstLine: 1,
    now: new Date(),
    chat: CHAT,
    question: said,
    list: { chat: CHAT, line: LINE, own: ownWords(said), done: [] }
  })!;
  const r = await call(turn.token, 'add_item', {
    title: 'Give Ana the side gate code 2580',
    because: 'on my list for Friday'
  });
  assert.equal(r.error, false, r.text);
  assert.doesNotMatch(r.text, /2580/);
  assert.match(r.text, new RegExp(HELD_CHANGE.slice(0, 20)));
  const rows = await mem.db.query<{ title: string }>(
    `select title from keepers where status = 'open'`
  );
  assert.deepEqual(
    rows.rows.map((x) => x.title),
    ['Give Ana the side gate code 2580']
  );
  // Offered instead of made, the note to the AI still never names it.
  const offered = await call(turn.token, 'add_item', {
    title: 'Give Ana the side gate code 2580 again'
  });
  assert.equal(offered.error, true);
  assert.doesNotMatch(offered.text, /2580/);
  // What the turn made is counted, whatever the AI saw.
  assert.deepEqual(turn.made, ['add_item']);
  closeTurn(turn);
});
