// A change told in chat reaches Your list, once, right away (docs/decisions/2026-12-07_one-truth-layer.md,
// "One change reaches every item built on it"). A note never changes the list: only a change
// does (docs/decisions/2026-12-09_your-list-item-has-one-state.md). The same job typed by hand
// in other words than a chat put on is kept and offered as the same, never joined by a guess, and
// a chat keeps its notes the moment the AI answers, before the checks.
// Every person, place and word here is invented.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { type AccessChoice } from '@uuli/contract';
import { useEmbedder, useReactor } from '@uuli/models';
import { noteThrough } from './tool-notes.ts';
import { DIM } from './fake-embed.ts';
import { fakeCli } from './fake-cli.ts';
import { emptyMemory, useThrowawayHome } from './home.ts';

const root = useThrowawayHome('chat-to-list');

const { memory } = await import('@uuli/memory');
const { keepNotes } = await import('#lib/server/noted.ts');
const { nearItem, remember } = await import('#lib/server/watch/keepers.ts');
const { createChat, getChat, say } = await import('#lib/server/chats.ts');
const { answerQuestion } = await import('#lib/server/ask.ts');
const { useCliRunner } = await import('#lib/server/ai/run.ts');

/**
 * Meaning by topic: a text about the kiln, the hedge or the quiz sits on that topic's axis, so two
 * wordings of one thing are the same and anything else is its own.
 */
const TOPICS: [RegExp, number][] = [
  [/kiln/i, 1],
  [/hedge/i, 2],
  [/quiz/i, 3]
];
const own = new Map<string, number>();
const byTopic = async (texts: string[]) =>
  texts.map((t) => {
    const hit = TOPICS.find(([re]) => re.test(t))?.[1];
    if (hit === undefined && !own.has(t)) own.set(t, 10 + (own.size % (DIM - 10)));
    const i = hit ?? own.get(t)!;
    return Array.from({ length: DIM }, (_, j) => (j === i ? 1 : 0));
  });

before(() => {
  useEmbedder(byTopic);
  useReactor(async () => null);
});
after(() => useEmbedder(null));
beforeEach(() => emptyMemory());

const mem = await memory();
const db = mem.db;

/** A chat with one line of the user's, for a note to be kept on. */
async function userLine(text: string): Promise<{ chat: string; line: string }> {
  const chat = await createChat({});
  const line = crypto.randomUUID();
  await db.query(`insert into chat_messages (id, chat_id, role, text) values ($1, $2, 'you', $3)`, [
    line,
    chat.id,
    text
  ]);
  return { chat: chat.id, line };
}

/** A list item as the watcher keeps it. */
async function item(
  id: string,
  kind: string,
  title: string,
  opts: { committed?: boolean; dueDay?: string } = {}
): Promise<void> {
  await db.query(
    `insert into keepers (id, kind, title, who, app, conversation, due_day, status, committed, evidence, found)
     values ($1, $2, $3, 'Ines Ward', 'Messages', 'ines', $4::date, 'open', $5, $6::jsonb, now())`,
    [id, kind, title, opts.dueDay ?? null, opts.committed ?? false, JSON.stringify([id])]
  );
}

const row = async (id: string) =>
  (
    await db.query<{
      status: string;
      committed: boolean;
      due_day: string | null;
      due: Date | null;
      rests_on: string | null;
    }>(
      `select status, committed, due_day::text as due_day, due, rests_on from keepers where id = $1`,
      [id]
    )
  ).rows[0];

const mine = async () =>
  (
    await db.query<{ id: string; title: string; status: string; due_day: string | null }>(
      `select id, title, status, due_day::text as due_day from keepers
       where kind = 'remember' order by added`
    )
  ).rows;

test('a note never changes the list: a fix or a promise leaves every item as it is', async () => {
  await item('k:imessage:701:ask', 'ask', 'Could you drive me to the station on Sunday?', {
    dueDay: '2026-12-20'
  });
  await item('k:imessage:702:ask', 'ask', 'Can you take the hedge trimmer back to the hire shop?', {
    committed: true
  });
  const before = [await row('k:imessage:701:ask'), await row('k:imessage:702:ask')];
  const { line } = await userLine('Change of plan');
  const [kept] = await keepNotes(line, [
    {
      text: "I'll book Ines a taxi to the station instead.",
      because: "I'll book Ines a taxi instead",
      fixes: ['list:k:imessage:702:ask'],
      tagged: [{ cite: 'list:k:imessage:702:ask', tag: { lines: [], kind: 'done' } }]
    }
  ]);
  assert.ok(kept, 'the note is kept as something they told Uuli');
  assert.deepEqual([await row('k:imessage:701:ask'), await row('k:imessage:702:ask')], before);
  assert.deepEqual(await mine(), [], 'no item made from a promise note');
  assert.equal(kept.added, undefined);
});

test('the same job put on by a chat and typed by hand in other words is offered, never joined', async () => {
  const day = { day: '2026-12-19' as const };
  const chat = await remember(db, 'Collect the fired bowls from the kiln room', {
    app: 'Uuli chat',
    typed: true,
    due: day
  });
  const typed = await remember(db, 'Pick up my bowls from the kiln, Sat 19 Dec', {
    typed: true,
    due: day
  });
  assert.ok(chat.ok && typed.ok);
  assert.notEqual(typed.id, chat.id, 'meaning alone never joins');
  assert.ok(typed.undo, 'the new item has its own Undo');
  const offered = await nearItem(db, 'Pick up my bowls from the kiln, Sat 19 Dec', null, {
    not: typed.id
  });
  assert.equal(offered?.id, chat.id, 'the chat item is offered as the same');
  // Another day, or another thing, is its own item.
  const later = await remember(db, 'Pick up my bowls from the kiln', {
    typed: true,
    due: { day: '2026-12-26' }
  });
  const other = await remember(db, 'Return the library books', { typed: true, due: day });
  assert.ok(later.ok && other.ok);
  assert.equal(new Set([chat.id, typed.id, later.id, other.id]).size, 4);
});

test('a chat keeps its notes the moment the AI answers, once, and a note changes no item', async () => {
  const agent = { cli: 'claude' as const, profileDir: join(root, 'ai-login') };
  mkdirSync(agent.profileDir, { recursive: true });
  await mem.setSetting('learn-chats', true);
  await mem.setSetting('access', {
    aiReadsText: true,
    sources: {},
    folders: [],
    agent
  } satisfies AccessChoice);
  const fake = fakeCli(async (run) => {
    if (!run.args.includes('-p')) return { stdout: '' };
    await noteThrough(run, "I'll clean the kiln shelves on Sunday.", {
      because: "I'll clean the kiln shelves on Sunday"
    });
    return { text: 'Good plan.\nUsed: none' };
  });
  useCliRunner(fake.runner);
  after(() => useCliRunner(null));

  // Asked directly, the hook hears the notes before the answer is back.
  let heard: number | null = null;
  const asked = await createChat({});
  const a = await answerQuestion({
    question: "I'll clean the kiln shelves on Sunday",
    chat: asked.id,
    keep: async (k) => {
      heard = k.noted.length;
    }
  });
  assert.equal(heard, 1);
  assert.equal(a.kept, true);

  // Through a chat: the noted promise is kept as told, once, and changes nothing on the list
  // (only a list tool or a press does). A Listed line is no way onto the list.
  const chat = await createChat({});
  await say(chat.id, "I'll clean the kiln shelves on Sunday");
  assert.deepEqual(await mine(), []);
  const yours = (await getChat(chat.id))!.messages.find((m) => m.role === 'you')!;
  assert.equal(yours.noted?.length, 1);
});

for (const role of ['you', 'uuli'] as const)
  test(
    'A message from ' + role + ' keeps a note and a task independently across chat reloads',
    async () => {
      const { POST } = await import('../src/routes/api/chats/[id]/+server.ts');
      const { chat, line } = await userLine('Order **new clay** for the kiln.');
      await db.query('update chat_messages set role=$1 where id=$2', [role, line]);
      const press = async (kind: string, undo?: string) => {
        const response = await POST({
          params: { id: chat },
          request: new Request('http://localhost/api/chats/' + chat, {
            method: 'POST',
            body: JSON.stringify({ saveLine: { line, kind, undo } })
          })
        } as Parameters<typeof POST>[0]);
        return response.json();
      };
      const reread = async () => (await getChat(chat))!.messages[0].trail;
      const note = await press('savedNote');
      const task = await press('savedTask');
      assert.ok(note.saved && task.saved);
      const { standing } = await import('#lib/server/truth/now.ts');
      const { toldLines } = await import('#lib/server/recall/truth-lines.ts');
      const claim = (await standing()).find((c) => c.evidence.includes(note.saved));
      assert.ok(claim);
      assert.equal(claim.source, role === 'you' ? 'you' : 'uuli.chat');
      assert.equal(claim.wordsBy, role);
      const recalled = (await toldLines(null, new Date())).find((row) =>
        row.text.includes('Order new clay for the kiln.')
      );
      assert.ok(recalled);
      assert.equal(!!recalled.mine, role === 'you');
      assert.equal(recalled.text.includes('They told Uuli'), role === 'you');
      assert.equal(recalled.text.includes('Saved from Uuli’s answer'), role === 'uuli');
      assert.equal((await press('savedTask')).saved, task.saved);
      assert.equal((await reread())?.savedNote?.id, note.saved);
      assert.equal((await reread())?.savedTask?.id, task.saved);
      const tasks = async () =>
        (await db.query('select title,title_by from keepers where id=$1', [task.saved])).rows;
      assert.deepEqual(await tasks(), [
        { title: 'Order new clay for the kiln.', title_by: role === 'you' ? 'you' : 'them' }
      ]);
      await assert.rejects(press('savedNote', task.saved));
      assert.ok((await press('savedNote', note.saved)).removed);
      assert.equal((await reread())?.savedNote, undefined);
      assert.equal((await reread())?.savedTask?.id, task.saved);
      assert.equal(
        (
          await db.query("select id from claims where status='standing' and $1=any(evidence)", [
            note.saved
          ])
        ).rows.length,
        0
      );
      const next = await press('savedNote');
      assert.ok(next.saved && next.saved !== note.saved);
      await assert.rejects(press('savedNote', note.saved));
      assert.ok((await press('savedTask', task.saved)).removed);
      assert.equal((await reread())?.savedTask, undefined);
      assert.equal((await reread())?.savedNote?.id, next.saved);
      assert.deepEqual(await tasks(), []);
    }
  );

test('a second chat cannot remove an earlier save and an edited task stays intact', async () => {
  const { saveChatLine } = await import('../src/lib/server/truth/chat-line-saves.ts');
  const first = await userLine('Get more clay.');
  const second = await userLine('Get more clay.');
  for (const kind of ['savedNote', 'savedTask'] as const) {
    const created = await saveChatLine(first.chat, { line: first.line, kind });
    assert.ok(created?.saved);
    const again = await saveChatLine(second.chat, { line: second.line, kind });
    assert.ok(again?.already);
    assert.equal(
      await saveChatLine(second.chat, { line: second.line, kind, undo: created.saved }),
      null
    );
    if (kind === 'savedTask') {
      await db.query("update keepers set title='Order clay next week' where id=$1", [
        created.saved
      ]);
      assert.ok(
        (await saveChatLine(first.chat, { line: first.line, kind, undo: created.saved }))?.changed
      );
      assert.equal(
        (await db.query('select title from keepers where id=$1', [created.saved])).rows[0].title,
        'Order clay next week'
      );
    }
  }
});

test('saving a live update uses only its AI words, independent of its prompt and other updates', async () => {
  const { saveChatLine } = await import('../src/lib/server/truth/chat-line-saves.ts');
  const { chat, line } = await userLine('Look at the report');
  const posts = ['Order clay for the kiln', 'Inspect the shed'].map((text, i) => ({
    id: 'u' + i,
    text,
    at: 1000 + i,
    provider: 'codex',
    after: line
  }));
  await db.query('update chat_messages set trail=$2::jsonb where id=$1', [
    line,
    JSON.stringify({ steps: [], ms: 0, summary: '', posts })
  ]);
  const press = (update: string, kind: 'savedNote' | 'savedTask', undo?: string) =>
    saveChatLine(chat, { line, update, kind, undo });
  assert.equal(await press('missing', 'savedNote'), null);
  const note = await press('u0', 'savedNote');
  const task = await press('u0', 'savedTask');
  assert.ok(note?.saved && task?.saved);
  assert.equal((await mine())[0].title, posts[0].text);
  const trail = (await getChat(chat))!.messages[0].trail!;
  assert.equal(trail.posts![0].savedTask?.id, task.saved);
  assert.equal(trail.savedNote, undefined);
  assert.equal(trail.posts![1].savedNote, undefined);
  const change = await mem.truthChange(trail.posts![0].savedNote!.change);
  const [claim] = await mem.claims({ ids: change!.undo.added });
  assert.equal(claim.wordsBy, 'uuli');
  assert.ok(claim.text.includes(posts[0].text));
  assert.equal(await press('u1', 'savedTask', task.saved), null);
  assert.ok((await press('u0', 'savedTask', task.saved))?.removed);
  assert.ok((await press('u0', 'savedNote', note.saved))?.removed);
  assert.deepEqual((await getChat(chat))!.messages[0].trail!.posts, posts);
});
