// A chat turn is kept once and always shows (round 9, a chat that went wrong). The same words
// noted twice in one answer are one note, bound to every line either names; a line holding two
// notes under one id still reads as one, and its Undo takes back both; a turn that went wrong says
// what it did and did not do; and Try again answers the same lines without doing anything twice.
// Every person, place and word here is invented.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { type AccessChoice } from '@uuli/contract';
import { useEmbedder, useReactor } from '@uuli/models';
import { DIM } from './fake-embed.ts';
import { fakeCli } from './fake-cli.ts';
import { noteThrough } from './tool-notes.ts';
import type { CliRun } from '../src/lib/server/ai/run.ts';
import { emptyMemory, useThrowawayHome } from './home.ts';

const root = useThrowawayHome('turn-kept-once');

const { memory } = await import('@uuli/memory');
const { oneNotePerId, keepNotes, unnote } = await import('#lib/server/noted.ts');
const { createChat, getChat, say, tryAgain, wentWrong, WENT_WRONG } =
  await import('#lib/server/chats.ts');
const { useCliRunner } = await import('#lib/server/ai/run.ts');
const { notesOf, takeNote } = await import('#lib/server/live/note-tool.ts');

/** Every text its own meaning: nothing is alike by meaning, so only words can join two lines. */
const own = new Map<string, number>();
before(() => {
  useEmbedder(async (texts) =>
    texts.map((t) => {
      if (!own.has(t)) own.set(t, own.size % DIM);
      return Array.from({ length: DIM }, (_, j) => (j === own.get(t) ? 1 : 0));
    })
  );
  useReactor(async () => null);
});
after(() => useEmbedder(null));
beforeEach(() => emptyMemory());

const mem = await memory();
const db = mem.db;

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

const open = async () =>
  (
    await db.query<{ id: string; title: string; due_day: string | null }>(
      `select id, title, due_day::text as due_day from keepers
       where status in ('open', 'maybe-changed') order by added`
    )
  ).rows;

/** The user's AI, answering every call with `text`. */
async function answers(
  text: (run: CliRun) => string | Promise<string>
): Promise<{ calls: () => number }> {
  const agent = { cli: 'claude' as const, profileDir: join(root, 'ai-login') };
  mkdirSync(agent.profileDir, { recursive: true });
  await mem.setSetting('learn-chats', true);
  await mem.setSetting('access', {
    aiReadsText: true,
    sources: {},
    folders: [],
    agent
  } satisfies AccessChoice);
  let calls = 0;
  const fake = fakeCli(async (run) => {
    if (!run.args.includes('-p')) return { stdout: '' };
    calls++;
    return { text: await text(run) };
  });
  useCliRunner(fake.runner);
  return { calls: () => calls };
}
after(() => useCliRunner(null));

test('one fact noted twice in a turn is one note that names both lines', async () => {
  const turn = { lines: [], now: new Date() };
  const typed = 'The pottery fair is in Hexham, not Alnwick. I sold two jugs.';
  const call = (text: string, fixes?: number) =>
    takeNote(turn, typed, { text, because: typed.split('. ')[fixes ? 0 : 1], fixes });
  await call('The pottery fair is in Hexham, not Alnwick.', 3);
  await call('the pottery fair is in Hexham, not Alnwick', 7);
  await call('I sold two jugs.');
  const notes = notesOf(turn);
  assert.equal(notes.length, 2);
  assert.deepEqual(notes[0].fixes, [3, 7]);
  assert.equal(notes[1].text, 'I sold two jugs.');
});

test('a line holding two notes under one id reads as one note, whatever else it holds', () => {
  const was = { status: 'open', due: null, committed: false, ask_again: false };
  const shown = oneNotePerId([
    {
      id: 'you:aa',
      text: 'Quiz night is Friday 18 Dec.',
      fresh: true,
      cares: [],
      changed: [{ id: 'k:1', title: 'Quiz', was: { ...was, due_day: '2026-12-17' } }]
    },
    {
      id: 'you:aa',
      text: 'Quiz night is Friday 18 Dec.',
      fresh: false,
      cares: [],
      changed: [{ id: 'k:1', title: 'Quiz', was: { ...was, due_day: '2026-12-18' } }]
    },
    { id: 'you:bb', text: 'I mended the gate.', fresh: true, cares: [] }
  ]);
  assert.deepEqual(
    shown.map((n) => n.id),
    ['you:aa', 'you:bb']
  );
  assert.equal(shown[0].changed?.length, 2);
  assert.equal(shown[0].fresh, true);
  // Nothing a stored row could hold makes it throw.
  assert.deepEqual(oneNotePerId(null), []);
  assert.deepEqual(oneNotePerId([null, 4, { text: 'no id' }] as never), []);
});

test('a chat whose line kept the same note twice opens, and Undo puts the item back as it was', async () => {
  const { chat, line } = await userLine('The quiz moved to Friday the 18th');
  await db.query(
    `insert into keepers (id, kind, title, app, due_day, status, committed, evidence, found)
     values ('k:quiz', 'plan', 'Quiz night at the Anchor', 'Messages', '2026-12-18', 'open', false, '[]', now())`
  );
  const was = (day: string) => ({
    status: 'open',
    due: null,
    due_day: day,
    committed: false,
    ask_again: false
  });
  const note = (day: string, fresh: boolean) => ({
    id: 'you:quiz',
    text: 'Quiz night is Friday 18 Dec.',
    fresh,
    cares: [],
    changed: [{ id: 'k:quiz', title: 'Quiz night at the Anchor', was: was(day) }]
  });
  // As a line kept before this fix holds it: changed from the 17th, then "changed" again.
  await db.query(`update chat_messages set noted = $2::jsonb where id = $1`, [
    line,
    JSON.stringify([note('2026-12-17', true), note('2026-12-18', false)])
  ]);
  const read = (await getChat(chat))!.messages.find((m) => m.id === line)!;
  assert.deepEqual(
    read.noted?.map((n) => n.id),
    ['you:quiz']
  );
  assert.equal(await unnote(chat, line, 'you:quiz'), true);
  const row = await db.query<{ due_day: string }>(
    `select due_day::text as due_day from keepers where id = 'k:quiz'`
  );
  assert.equal(row.rows[0].due_day, '2026-12-17');
  const after = await db.query<{ noted: unknown }>(
    `select noted from chat_messages where id = $1`,
    [line]
  );
  assert.equal(after.rows[0].noted, null);
});

test('a turn that went wrong says so, and what was and was not done', () => {
  assert.equal(wentWrong([], []), `${WENT_WRONG} Nothing was changed.`);
  const said = wentWrong(
    ['I fed the neighbour’s cat.'],
    ['On your list: "Feed the cat", Sat 12 Dec.']
  );
  assert.ok(said.startsWith(WENT_WRONG));
  assert.match(said, /- Noted: I fed the neighbour’s cat\./);
  assert.match(said, /- On your list: "Feed the cat"/);
  assert.match(said, /Not done: the answer to your message\./);
});

test('Try again answers the same lines and keeps nothing twice', async () => {
  const ai = await answers(async (run) => {
    await noteThrough(run, "I'll run the recycling down to the tip Saturday morning.", {
      because: "I'll take the recycling to the tip Saturday"
    });
    return "Here's your week.";
  });
  // Worded another way this time, as a second answer is: only the turn knows it is the same.
  // A first try that kept its note and list item, then went wrong before its answer.
  const chat = await createChat({});
  const line = crypto.randomUUID();
  await db.query(`insert into chat_messages (id, chat_id, role, text) values ($1, $2, 'you', $3)`, [
    line,
    chat.id,
    "I'll take the recycling to the tip Saturday. Also put the garage call on my list."
  ]);
  const kept = await keepNotes(line, [
    {
      text: "I'll take the recycling to the tip on Saturday.",
      because: "I'll take the recycling to the tip Saturday"
    }
  ]);
  assert.deepEqual(
    kept.flatMap((n) => n.added ?? []),
    [],
    'the noted promise adds nothing'
  );
  // The list item the first try's add_item made.
  await db.query(
    `insert into keepers (id, kind, title, status, evidence, found, committed)
     values ('k:garage', 'remember', 'Ring the garage about the clutch Saturday', 'open', '[]', now(), true)`
  );
  const failed = crypto.randomUUID();
  await db.query(
    `insert into chat_messages (id, chat_id, role, text, failed) values ($1, $2, 'uuli', $3, true)`,
    [failed, chat.id, wentWrong([], [])]
  );
  const before = (await open()).map((k) => k.id).sort();
  assert.equal(before.length, 1);

  // Only the last answer, and only one that went wrong, can be tried again.
  assert.equal(await tryAgain(chat.id, crypto.randomUUID()), null);
  const said = await tryAgain(chat.id, failed);
  assert.ok(said && said !== 'busy');
  assert.equal(said.reply.failed, false);
  assert.ok(ai.calls() > 0);
  assert.deepEqual((await open()).map((k) => k.id).sort(), before);
  const rows = (await getChat(chat.id))!.messages;
  assert.deepEqual(
    rows.map((m) => m.role),
    ['you', 'uuli']
  );
  assert.ok(!rows.some((m) => m.id === failed));
});

for (const fails of [false, true])
  test(
    'retry keeps file and install cards when the next answer ' + (fails ? 'fails' : 'succeeds'),
    async () => {
      await answers(() => 'Ready.');
      if (fails) useCliRunner(fakeCli(async () => ({ code: 1, stderr: 'Unavailable' })).runner);
      const { chat } = await userLine('Check the sample.');
      const failed = crypto.randomUUID();
      await db.query(
        "insert into chat_messages(id,chat_id,role,text,failed) values($1,$2,'uuli','Interrupted',true)",
        [failed, chat]
      );
      const { newSet, saveSet, wait, setsOf } = await import('#lib/server/live/changes.ts');
      const { installsOf } = await import('#lib/server/live/installs.ts');
      const { writeFileSync } = await import('node:fs');
      const { uuliHome } = await import('@uuli/memory');
      const { GET } = await import('../src/routes/api/chats/[id]/+server.ts');
      const ids = [];
      for (const state of ['applied', 'waiting'] as const) {
        const set = newSet(chat, 'ask');
        const name = state + '.txt';
        wait(set, {
          kind: 'create',
          root,
          path: join(root, name),
          shown: name,
          base: null,
          baseText: null,
          text: 'sample'
        }).state = state;
        set.message = failed;
        saveSet(set);
        ids.push(set.id);
      }
      writeFileSync(
        join(uuliHome(), 'changes', 'installs.json'),
        JSON.stringify({
          items: [
            {
              id: 'tool',
              chat,
              message: failed,
              state: 'installed',
              name: 'orchard-demo',
              manager: 'npm',
              at: new Date().toISOString()
            }
          ]
        })
      );
      const said = await tryAgain(chat, failed);
      assert.ok(said && said !== 'busy');
      assert.equal(said.reply.failed, fails);
      assert.notEqual(said.reply.id, failed);
      const response = await GET({ params: { id: chat } } as never);
      const messages = (await response.json()).messages;
      assert.deepEqual(
        messages
          .at(-1)
          .sets?.map((set: { id: string }) => set.id)
          .sort(),
        ids.sort()
      );
      assert.deepEqual(
        setsOf(chat).map((set) => set.message),
        [said.reply.id, said.reply.id]
      );
      assert.equal(installsOf(chat)[0].message, said.reply.id);
    }
  );
