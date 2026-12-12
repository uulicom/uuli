// Shape S: an answer carries its own change cards. For any run of chat turns that change files,
// the same file across turns included (two turns that write one note, as in eval 16), the chat
// read (`GET /api/chats/<id>`) gives every answer the change sets of its own turn and no other, and
// the reply of a turn carries them too: the page needs no second read to draw them. Every name and
// file here is made up.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';
import { forAll, seedOf } from './property/gen.ts';

const dir = useThrowawayHome('chat-read-sets', { scan: true, closeMemory: true });
const notes = join(dir, 'home', 'Notes');
mkdirSync(notes, { recursive: true });

const { memory } = await import('@uuli/memory');
const { handleLocalMcp } = await import('../src/lib/server/live/server.ts');
const { closeTurn, openTurn } = await import('../src/lib/server/live/turn.ts');
const { linkSets } = await import('../src/lib/server/live/changes.ts');
const { createChat } = await import('../src/lib/server/chats.ts');
const route = await import('../src/routes/api/chats/[id]/+server.ts');

const ACCESS = {
  sources: {},
  folders: [],
  agent: { cli: 'claude' as const },
  liveReads: true,
  liveWrites: true,
  writeFolders: [{ path: notes, kind: 'everyday' as const }]
};

const FILES = ['heron.md', 'plover.md'] as const;

async function call(token: string, name: string, args: Record<string, unknown>) {
  const r = await handleLocalMcp(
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
  const body = (await r.json()) as { result?: unknown };
  assert.ok(body.result, `${name} answered`);
}

/** The chat read as the page gets it: each answer's sets, by the files they name. */
async function read(chat: string) {
  const res = await route.GET({ params: { id: chat } } as never);
  return (await res.json()) as {
    messages: { id: string; role: string; sets?: { id: string; items: { shown: string }[] }[] }[];
  };
}

test('every answer in the chat read carries the change sets of its own turn, and no other', async () => {
  await (await memory()).setSetting('access', ACCESS);
  for (const f of FILES) writeFileSync(join(notes, f), `${f}\n`);
  await forAll(
    seedOf('chat-read-sets'),
    6,
    (r) =>
      Array.from({ length: r.int(2, 4) }, () =>
        // Each turn writes one or both notes, or nothing: the same file in two turns is common.
        r.chance(0.2) ? [] : r.pickN(FILES, r.int(1, FILES.length))
      ),
    async (turns) => {
      const chat = (await createChat({ title: 'Notes' })).id;
      const db = (await memory()).db;
      const made = new Map<string, string[]>();
      for (const [n, files] of turns.entries()) {
        await db.query(
          `insert into chat_messages (id, chat_id, role, text) values ($1, $2, 'you', $3)`,
          [randomUUID(), chat, `turn ${n}`]
        );
        const turn = openTurn({
          agent: ACCESS.agent,
          access: ACCESS,
          firstLine: 1,
          now: new Date(),
          chat,
          question: `turn ${n}`
        })!;
        for (const f of files)
          await call(turn.token, 'write_file', { path: `~/Notes/${f}`, text: `turn ${n}\n` });
        closeTurn(turn);
        // As `chats.ts` does: the turn's sets are tied to its answer before the answer is kept.
        const answer = randomUUID();
        linkSets(chat, answer);
        await db.query(
          `insert into chat_messages (id, chat_id, role, text) values ($1, $2, 'uuli', $3)`,
          [answer, chat, `answer ${n}`]
        );
        made.set(answer, [...files].sort());
      }
      const got = await read(chat);
      for (const m of got.messages.filter((x) => x.role === 'uuli')) {
        const files = (m.sets ?? [])
          .flatMap((s) => s.items.map((i) => i.shown.split('/').pop()!))
          .sort();
        const want = made.get(m.id) ?? [];
        if (JSON.stringify([...new Set(files)]) !== JSON.stringify(want))
          return `answer ${m.id} carries ${files.join(', ') || 'nothing'}, its turn wrote ${want.join(', ') || 'nothing'}`;
      }
      for (const m of got.messages.filter((x) => x.role === 'you'))
        if (m.sets?.length) return 'a line of the user carries sets';
      return true;
    }
  );
});

test('a set with changes waiting carries its one-time Apply code in the chat read', async () => {
  const chat = (await createChat({ title: 'Code' })).id;
  const turn = openTurn({
    agent: ACCESS.agent,
    access: ACCESS,
    firstLine: 1,
    now: new Date(),
    chat,
    question: 'tidy the note'
  })!;
  await call(turn.token, 'write_file', { path: '~/Notes/heron.md', text: 'egrets\n' });
  closeTurn(turn);
  const answer = randomUUID();
  linkSets(chat, answer);
  await (
    await memory()
  ).db.query(`insert into chat_messages (id, chat_id, role, text) values ($1, $2, 'uuli', 'ok')`, [
    answer,
    chat
  ]);
  const first = await read(chat);
  const again = await read(chat);
  const code = (m: typeof first) =>
    (m.messages.find((x) => x.id === answer)?.sets?.[0] as { code?: string } | undefined)?.code;
  assert.ok(code(first), 'a waiting set carries a code');
  // A second read gives the same code, so the one the page holds still applies.
  assert.equal(code(again), code(first));
});
