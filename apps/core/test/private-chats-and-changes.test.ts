// A private chat's title in lists, and what a chat changed in Settings' "What Uuli changed".
// One throwaway memory; every person, chat and file here is made up.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { useEmbedder } from '@uuli/models';
import { ownAxes } from './fake-embed.ts';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('private-chats', { closeMemory: true });
before(() => useEmbedder(ownAxes()));
after(() => useEmbedder(null));

const { memory } = await import('@uuli/memory');
const { createChat } = await import('../src/lib/server/chats.ts');
const { privateTitle, shownChats, shownTitle } = await import('../src/lib/server/chat-privacy.ts');
const { searchChats } = await import('../src/lib/server/chat-search.ts');
const { quickFind } = await import('../src/lib/server/quick-find.ts');
const listRoute = await import('../src/routes/api/chats/+server.ts');
const chatRoute = await import('../src/routes/api/chats/[id]/+server.ts');
const { addItem, newSet, saveSet } = await import('../src/lib/server/live/changes.ts');
const { changesDir } = await import('../src/lib/server/live/journal.ts');
const { chatChanges } = await import('../src/lib/server/live/made.ts');
const { changedRows, chatRowLine } = await import('../src/lib/settings/changed-rows.ts');

const mem = await memory();
const db = mem.db;

/** A chat with the user's first line and Uuli's answer, as a chat keeps them. */
async function chatWith(first: string, rules: unknown = null): Promise<string> {
  const c = await createChat({ title: first });
  await db.query(`insert into chat_messages (id, chat_id, role, text) values ($1, $2, 'you', $3)`, [
    `${c.id}-1`,
    c.id,
    first
  ]);
  await db.query(
    `insert into chat_messages (id, chat_id, role, text, rules) values ($1, $2, 'uuli', 'Done.', $3::jsonb)`,
    [`${c.id}-2`, c.id, rules === null ? null : JSON.stringify(rules)]
  );
  return c.id;
}

/** The list as the sidebar reads it. */
async function listed(): Promise<
  { id: string; title: string; sidebarTitle?: string; last?: string | null; private: boolean }[]
> {
  return ((await (await listRoute.GET()).json()) as { chats: never[] }).chats;
}

const post = (id: string, body: object) =>
  chatRoute.POST({
    params: { id },
    request: new Request(`http://127.0.0.1/api/chats/${id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    })
  } as Parameters<typeof chatRoute.POST>[0]);

test('the sidebar extends only matching automatic titles and keeps the saved name', async () => {
  const text = 'Compare the last three versions of the landing page\n   for the spring collection.';
  const id = await chatWith(text);
  const row = async () => (await listed()).find((c) => c.id === id)!;
  const initial = await row();
  assert.equal(initial.title, text.slice(0, 47).trimEnd() + '…');
  assert.equal(initial.sidebarTitle, text.replace(/\s+/g, ' '));
  assert.equal(await shownTitle(id), initial.title);
  assert.ok(!('opening' in initial));
  await post(id, { rename: initial.title });
  assert.equal((await row()).sidebarTitle, undefined);

  const long = await chatWith('Long example '.repeat(1000) + 'never include this ending');
  const result = (await listed()).find((c) => c.id === long)!;
  assert.ok(result.sidebarTitle && result.sidebarTitle.length <= 160);
  assert.doesNotMatch(JSON.stringify(result), /never include this ending/);
});

test('private, internal, or mismatched openings never extend sidebar titles', async () => {
  const first = 'Please check the invitation schedule for our April event with hidden details';
  const hidden = await chatWith(first, [{ id: 'g-hide', phrase: 'April', kind: 'never_say' }]);
  const marked = await chatWith(first);
  await post(marked, { titlePrivate: true });
  const internal = await chatWith(first);
  await db.query(
    `update chat_messages set trail='{"internalPrompt":true}' where chat_id=$1 and role='you'`,
    [internal]
  );
  const different = await chatWith(first);
  await db.query(`update chats set title='An unrelated name…' where id=$1`, [different]);
  const rows = await listed();
  for (const id of [hidden, marked, internal, different]) {
    const row = rows.find((c) => c.id === id)!;
    assert.equal(row.sidebarTitle, undefined);
    assert.doesNotMatch(JSON.stringify(row), /hidden details/);
  }
});

test('renaming keeps a private chat private and rejects empty or oversized names', async () => {
  const id = await chatWith('Sketches');
  await post(id, { titlePrivate: true });
  assert.ok((await post(id, { rename: '  Harbour   plans  ' })).ok);
  assert.equal((await listed()).find((c) => c.id === id)?.private, true);
  assert.notEqual(await shownTitle(id), 'Harbour plans');
  for (const rename of [' ', 42, 'x'.repeat(121)])
    await assert.rejects(post(id, { rename }), { status: 400 });
  await post(id, { titlePrivate: false });
  assert.equal(await shownTitle(id), 'Harbour plans');
});
describe('a private chat shows a neutral title in lists', () => {
  beforeEach(async () => {
    for (const t of ['chat_messages', 'chats']) await db.query(`delete from ${t}`);
    await db.query(`delete from guardrails where not builtin`);
  });

  test('"Private chat" and the day, with the year only when it is not this one', () => {
    const now = new Date(2026, 11, 8, 12);
    assert.equal(privateTitle(new Date(2026, 11, 7, 9), now), 'Private chat, 7 Dec');
    assert.equal(privateTitle(new Date(2025, 2, 14, 9), now), 'Private chat, 14 Mar 2025');
  });

  test('a chat whose answer made a rule is private in the list, its last line left out, its title kept inside', async () => {
    const id = await chatWith('Forget the garden party for Wren completely', [
      { id: 'g-1', phrase: 'the garden party for Wren', kind: 'never_say' }
    ]);
    const plain = await chatWith('What time is the bin collection on Thursday?');

    const rows = await listed();
    const hidden = rows.find((c) => c.id === id)!;
    assert.equal(hidden.private, true);
    assert.match(hidden.title, /^Private chat, \d{1,2} [A-Z][a-z]{2}/);
    assert.equal(hidden.last, null);
    assert.doesNotMatch(JSON.stringify(rows), /garden party|Wren/);
    assert.equal(rows.find((c) => c.id === plain)!.private, false);
    // Inside the chat, its own title and lines are as they were.
    const inside = (await (await chatRoute.GET({ params: { id } } as never)).json()) as {
      chat: { title: string };
      messages: { role: string; text: string; covered?: boolean }[];
    };
    assert.match(inside.chat.title, /garden party for Wren/);
    const reply = inside.messages.find((m) => m.role === 'uuli')!;
    assert.equal(reply.text, 'Done.');
    assert.ok(!reply.covered);
  });

  test("a chat's words never make it private: only a rule made in it, or the menu", async () => {
    await mem.saveGuardrail({
      id: 'g-surprise',
      kind: 'never_say',
      phrase: 'surprise trip',
      builtin: false,
      enabled: true
    });
    const said = await chatWith('Help me plan the surprise trip to Lisbon for Odile');
    const made = await chatWith('Keep the surprise trip from Odile', [
      {
        id: 'g-surprise',
        phrase: 'surprise trip',
        kind: 'never_say'
      }
    ]);
    const kept = await shownChats([
      ...(
        await db.query<{ id: string; title: string; created_at: string }>(
          `select * from chats where id = any($1::text[])`,
          [[said, made]]
        )
      ).rows
    ]);
    assert.equal(kept.find((c) => c.id === said)!.private, false);
    assert.equal(kept.find((c) => c.id === made)!.private, true);
    assert.match((await shownTitle(made))!, /^Private chat, /);
  });

  test('any chat can be made private from its menu, and shown again, even when a rule names it', async () => {
    const id = await chatWith('Notes on the quarterly figures for Halvard');
    assert.equal((await listed()).find((c) => c.id === id)!.private, false);

    assert.equal((await post(id, { titlePrivate: true })).status, 200);
    assert.equal((await listed()).find((c) => c.id === id)!.private, true);

    const ruled = await chatWith('Forget the tribunal date completely', [
      { id: 'g', phrase: 'x', kind: 'never_say' }
    ]);
    await post(ruled, { titlePrivate: false });
    assert.equal((await listed()).find((c) => c.id === ruled)!.private, false);
    // Back to the rules: the rule it made makes it private again.
    await post(ruled, { titlePrivate: null });
    assert.equal((await listed()).find((c) => c.id === ruled)!.private, true);
  });
});

describe('a private chat stays findable by the person who had it', () => {
  beforeEach(async () => {
    for (const t of ['chat_messages', 'chats']) await db.query(`delete from ${t}`);
    await db.query(`delete from guardrails where not builtin`);
    await mem.saveGuardrail({
      id: 'g-op',
      kind: 'never_say',
      phrase: 'hip operation',
      builtin: false,
      enabled: true
    });
  });

  test('a search looks inside the lines, and a private chat is found without exposing the line that matched', async () => {
    const id = await chatWith('My aunt Rosalind has her hip operation on Friday, what do I pack?');
    await db.query(
      `insert into chat_messages (id, chat_id, role, text) values ($1, $2, 'you', $3)`,
      [`${id}-3`, id, 'Remind me the ward is Larkspur, on the fourth floor.']
    );
    await post(id, { titlePrivate: true });
    await chatWith('Plan the allotment rota for spring');

    const found = await searchChats('larkspur ward');
    assert.deepEqual(
      found.map((f) => f.id),
      [id]
    );
    assert.equal(found[0].snippet, undefined);
    // Every word must start a word: "spur" finds nothing, "allot" finds the rota with its line.
    assert.equal((await searchChats('spur')).length, 0);
    const rota = await searchChats('allot');
    assert.equal(rota.length, 1);
    assert.match(rota[0].snippet!, /allotment rota/);

    // In the sidebar it keeps its neutral title; ⌘K lists it as a chat, never as held.
    assert.match((await shownTitle(id))!, /^Private chat, /);
    const k = await quickFind('larkspur');
    assert.deepEqual(
      k.chats?.map((c) => c.id),
      [id]
    );
  });

  test('chat search shows matches for password examples', async () => {
    const id = await chatWith('Where did I put the wifi details for the shed?');
    await db.query(
      `insert into chat_messages (id, chat_id, role, text) values ($1, $2, 'you', $3)`,
      [`${id}-3`, id, 'shed wifi password is Gq7#vLp2!xR9 keep it safe']
    );
    const found = await searchChats('wifi password');
    assert.equal(found.length, 1);
    assert.match(found[0].snippet!, /wifi password/);
  });
});

describe('What Uuli changed lists what a chat changed, newest first', () => {
  test('files a chat made or changed, and a tool it installed, each a row with its chat, and nothing still waiting', async () => {
    await db.query(`delete from chats`);
    const id = await chatWith('Make me an .ics of my Wednesday focus blocks');
    const made = newSet(id, 'ask');
    made.at = '2026-12-06T10:00:00.000Z';
    addItem(made, {
      kind: 'create',
      path: '/Users/someone/Downloads/Wednesday blocks.ics',
      shown: '~/Downloads/Wednesday blocks.ics',
      root: '/Users/someone/Downloads',
      state: 'applied',
      base: null,
      added: 12,
      removed: 0
    });
    saveSet(made);
    const two = newSet(id, 'ask');
    two.at = '2026-12-06T11:00:00.000Z';
    for (const n of ['a.md', 'b.md'])
      addItem(two, {
        kind: 'edit',
        path: `/Users/someone/Documents/${n}`,
        shown: `~/Documents/${n}`,
        root: '/Users/someone/Documents',
        state: n === 'a.md' ? 'undone' : 'applied',
        base: 'abc',
        added: 1,
        removed: 1
      });
    saveSet(two);
    const waits = newSet(id, 'ask');
    addItem(waits, {
      kind: 'edit',
      path: '/Users/someone/Documents/c.md',
      shown: '~/Documents/c.md',
      root: '/Users/someone/Documents',
      state: 'waiting',
      added: 1,
      removed: 0
    });
    saveSet(waits);
    mkdirSync(changesDir(), { recursive: true });
    writeFileSync(
      join(changesDir(), 'installs.json'),
      JSON.stringify({
        said: {},
        items: [
          {
            id: 'i1',
            chat: id,
            message: null,
            manager: 'brew',
            name: 'ffmpeg',
            cask: false,
            why: 'To cut the clip.',
            at: '2026-12-06T09:00:00.000Z',
            installed: '2026-12-06T09:01:00.000Z',
            state: 'installed'
          }
        ]
      })
    );

    const rows = await chatChanges();

    assert.deepEqual(
      rows.map((r) => r.title),
      ['Changed a.md and 1 more', 'Made Wednesday blocks.ics', 'Installed ffmpeg']
    );
    assert.equal(rows[0].undoneCount, 1);
    assert.equal(rows[0].undone, false);
    assert.equal(rows[1].where, '~/Downloads');
    assert.match(chatRowLine(rows[1]), /^~\/Downloads · from the chat Make me an \.ics/);
    assert.equal(rows[2].kind, 'install');

    // With the journal's moves and drafts: one list, newest first.
    const merged = changedRows(
      [
        {
          id: 'b1',
          at: '2026-12-06T10:30:00.000Z',
          title: 'Receipts',
          action: 'move',
          where: '/Users/someone/Documents/Receipts',
          count: 3,
          bytes: 100,
          undone: false
        }
      ],
      rows
    );
    assert.deepEqual(
      merged.map((r) => r.id),
      [`c:${two.id}`, 'j:b1', `c:${made.id}`, 'c:i1']
    );
  });

  test("a private chat's change names the chat by its neutral title", async () => {
    const id = await chatWith('Forget the adoption papers completely', [
      { id: 'g', phrase: 'x', kind: 'never_say' }
    ]);
    const set = newSet(id, 'ask');
    addItem(set, {
      kind: 'create',
      path: '/Users/someone/Documents/letter.pdf',
      shown: '~/Documents/letter.pdf',
      root: '/Users/someone/Documents',
      state: 'applied',
      base: null,
      added: 0,
      removed: 0
    });
    saveSet(set);
    const row = (await chatChanges()).find((r) => r.id === set.id)!;
    assert.match(row.chatTitle!, /^Private chat, /);
  });
});

test('Settings lists only commands with recorded file changes', async () => {
  const id = await chatWith('Check the orchard map');
  const set = newSet(id, 'session');
  const run = {
    kind: 'command' as const,
    path: '/project',
    shown: '~/project',
    root: '/project',
    state: 'applied' as const,
    added: 0,
    removed: 0,
    code: 1,
    command: 'grep orchard map.ts'
  };
  addItem(set, { ...run, changed: [] });
  saveSet(set);
  assert.ok(!(await chatChanges()).some((r) => r.id === set.id));
  addItem(set, { ...run, command: 'npm test', changed: ['map.ts'] });
  saveSet(set);
  assert.equal((await chatChanges()).find((r) => r.id === set.id)?.count, 1);
});
