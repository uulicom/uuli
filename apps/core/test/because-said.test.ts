// Every change tool takes `because` and `said` (Phase 0 of the durable plan): optional, unused for
// now, so the consent gate can read them later without each fix editing the tool server. Read
// tools take neither. Every word here is made up.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SAID_WHERE } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('because-said', { closeMemory: true });

const { handleLocalMcp } = await import('../src/lib/server/live/server.ts');
const { closeTurn, openTurn } = await import('../src/lib/server/live/turn.ts');
const { ownWords } = await import('../src/lib/server/chat/own-words.ts');

const ACCESS = { sources: {}, folders: [], agent: { cli: 'claude' as const } };
const CHAT = 'chat-kiln';
const SAID = 'move the glaze order to Friday';

async function rpc(token: string, method: string, params?: Record<string, unknown>) {
  const r = await handleLocalMcp(
    new Request('http://127.0.0.1/mcp/local', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${token}`,
        'mcp-protocol-version': '2025-06-18'
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params && { params }) })
    })
  );
  return (await r.json()) as {
    result?: {
      tools?: { name: string; inputSchema: { properties?: Record<string, { enum?: string[] }> } }[];
      content?: { text: string }[];
      isError?: boolean;
    };
    error?: unknown;
  };
}

function turn() {
  return openTurn({
    agent: ACCESS.agent,
    access: ACCESS,
    firstLine: 1,
    now: new Date(),
    chat: CHAT,
    question: SAID,
    list: { chat: CHAT, line: 'line-kiln', own: ownWords(SAID), done: [] }
  })!;
}

/** The change tools a chat with only its list has: the list's and the rules'. */
const CHANGES = [
  'change_item',
  'add_item',
  'merge_items',
  'make_rule',
  'change_rule',
  'remove_rule'
];

test('every change tool takes because and said; a read tool takes neither', async () => {
  const t = turn();
  try {
    const tools = (await rpc(t.token, 'tools/list')).result?.tools ?? [];
    const byName = new Map(tools.map((x) => [x.name, x.inputSchema.properties ?? {}]));
    for (const name of CHANGES) {
      const props = byName.get(name);
      assert.ok(props, `${name} is offered`);
      assert.ok(props.because, `${name} takes because`);
      assert.deepEqual(props.said?.enum, [...SAID_WHERE], `${name} takes said`);
    }
    for (const name of ['list_items', 'list_rules']) {
      const props = byName.get(name);
      assert.ok(props, `${name} is offered`);
      assert.equal(props.because, undefined, `${name} takes no because`);
    }
  } finally {
    closeTurn(t);
  }
});

test('a said outside its two values is refused before the tool runs', async () => {
  const t = turn();
  try {
    const body = await rpc(t.token, 'tools/call', {
      name: 'change_item',
      arguments: {
        id: 'k-none',
        after: { due: '2026-11-20' },
        because: SAID,
        said: 'to_someone'
      }
    });
    const refused = !!body.error || !!body.result?.isError;
    assert.ok(refused, 'refused');
    const text = body.result?.content?.map((c) => c.text).join('\n') ?? JSON.stringify(body.error);
    assert.match(text, /said/);
  } finally {
    closeTurn(t);
  }
});
