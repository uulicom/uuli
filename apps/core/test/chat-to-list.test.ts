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
