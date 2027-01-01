// A chat's list tools (docs/decisions/2026-12-07_chat-edits-the-list.md,
// docs/decisions/2026-12-09_your-list-item-has-one-state.md): the AI reads the list with ids and
// changes one item by id with `change_item`, the item's state after, through the truth layer, with a card and Undo under the
// user's line, acting when the user's own words this turn hold its `because`, else offered on a
// card (`consent.ts`). Every person, item and message here is made up.
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { dayOf } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';
import { ownAxes } from './fake-embed.ts';

useThrowawayHome('chat-list-tools', { closeMemory: true });

const { memory } = await import('@uuli/memory');
const { handleLocalMcp } = await import('../src/lib/server/live/server.ts');
const { closeTurn, openTurn } = await import('../src/lib/server/live/turn.ts');
const { ownWords } = await import('../src/lib/server/chat/own-words.ts');
const { addItem, inZone, moveToo, readToolDue } = await import('../src/lib/server/live/list.ts');
const { typedOf } = await import('../src/lib/server/live/consent.ts');
const { notesOf } = await import('../src/lib/server/live/note-tool.ts');
const { POST: pressRemember } = await import('../src/routes/api/remember/+server.ts');
const { POST: undoRemember } = await import('../src/routes/api/undo/+server.ts');
const { LEARN_SETTING } = await import('../src/lib/server/learned.ts');
const { unnote } = await import('../src/lib/server/noted.ts');
const { listRow } = await import('../src/lib/server/truth/list.ts');
const { purposeLabel } = await import('../src/lib/server/ai/purposes.ts');
before(async () => (await import('@uuli/models')).useEmbedder(ownAxes()));
after(async () => (await import('@uuli/models')).useEmbedder(null));

/** The read switch off: a chat still has its list tools, and nothing else. */
const ACCESS = { aiReadsText: true, sources: {}, folders: [], agent: { cli: 'claude' as const } };
const CHAT = 'chat-orchard';
const LINE = 'line-orchard';

async function rpc(token: string, method: string, params?: Record<string, unknown>) {
  return handleLocalMcp(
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
}

/** What the user typed in each open turn, by its token: a change's `because` by default. */
const typedIn = new Map<string, string>();

/**
 * A tool call as the AI makes it. A change rests on the user's words: by default all they typed,
 * as the AI copies them; a test that means otherwise passes its own `because`.
 */
async function call(token: string, name: string, args: Record<string, unknown>) {
  const typed = typedIn.get(token);
  const withBecause =
    name !== 'list_items' && !('because' in args) && typed ? { ...args, because: typed } : args;
  const body = (await (
    await rpc(token, 'tools/call', { name, arguments: withBecause })
  ).json()) as {
    result?: { content: { text: string }[]; isError?: boolean; _meta?: Record<string, unknown> };
  };
  assert.ok(body.result, `${name} answered`);
  return {
    text: body.result.content.map((c) => c.text).join('\n'),
    error: !!body.result.isError,
    waiting: body.result._meta?.['uuli/outcome'] === 'waiting'
  };
}

/** A turn for one message of the user's, as a chat opens it. */
function turnFor(said: string, agent: import('@uuli/contract').AgentChoice = ACCESS.agent) {
  const turn = openTurn({
    agent,
    access: ACCESS,
    firstLine: 1,
    now: new Date(),
    chat: CHAT,
    question: said,
    list: { chat: CHAT, line: LINE, own: ownWords(said), done: [] }
  })!;
  typedIn.set(turn.token, typedOf(said));
  return turn;
}

async function cards(): Promise<
  { id: string; text: string; tool?: string; waiting?: boolean; because?: string }[]
> {
  const r = await (
    await memory()
  ).db.query<{
    noted:
      { id: string; text: string; tool?: string; waiting?: boolean; because?: string }[] | null;
  }>(`select noted from chat_messages where id = $1`, [LINE]);
  return r.rows[0]?.noted ?? [];
}

beforeEach(async () => {
  const mem = await memory();
  await mem.setSetting('access', ACCESS);
  await mem.setSetting(LEARN_SETTING, true);
  await mem.db.query('delete from keepers');
  // Each test starts from the list's rows alone: no claim an earlier test made.
  await mem.db.query('delete from claims');
  await mem.db.query('delete from chat_messages');
  await mem.db.query('delete from chats');
  await mem.db.query(`insert into chats (id, title) values ($1, 'Orchard')`, [CHAT]);
  await mem.db.query(
    `insert into chat_messages (id, chat_id, role, text) values ($1, $2, 'you', 'my words')`,
    [LINE, CHAT]
  );
  await mem.db.query(
    `insert into keepers (id, kind, title, who, due, committed, confidence, title_by, reply) values
       ('k-quince', 'ask', 'Can you prune the quince Saturday?', 'Ines Varga',
        '2026-12-12T10:00:00Z', false, 'heard', 'them', null),
       ('k-pears', 'ask', 'Any chance you can cover the pear stall Thursday 9 till 1?', 'Tomas Reid',
        '2026-12-10T09:00:00Z', true, 'confirmed', 'them', 'Aye probably, let me check'),
       ('k-whips', 'remember', 'Order two pear whips', null, null, true, 'confirmed', 'you', null),
       ('k-whips-2', 'promise', 'I will order the pear whips', 'Ines Varga', null, true, 'heard', 'you', null)`
  );
});

describe('a chat has its list tools in every turn', () => {
  test("with the read switch off, only permission suggestions, list, rule, note, day, draft, control, earlier chat, Uuli's own search and public web search tools are offered", async () => {
    const turn = turnFor('Move the quince to Sunday at 11:30');
    const body = (await (await rpc(turn.token, 'tools/list')).json()) as {
      result: { tools: { name: string }[] };
    };
    const names = body.result.tools.map((t) => t.name).sort();
    // The rule tools read nothing on this Mac but the user's own rules
    // (docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md). The day tools read only
    // what Uuli noted, by date (docs/decisions/2026-12-09_the-ai-asks-for-a-day-by-its-date.md).
    // search_memory and read_text read only what Uuli already keeps: the lean turn sends no recall
    // up front, so they are offered with the read switch off too. search_web is offered in every
    // chat (docs/decisions/2026-12-10_a-chat-can-search-the-public-web.md).
    assert.deepEqual(names, [
      'add_item',
      'app_time',
      'change_item',
      'change_rule',
      'draft',
      'forget',
      'how_they_write',
      'list_items',
      'list_rules',
      'make_rule',
      'merge_items',
      'note',
      'read_chat',
      'read_day',
      'read_text',
      'remove_rule',
      'request_permission',
      'scam_steps',
      'search_chats',
      'search_memory',
      'search_web',
      'set_bucket_use'
    ]);
    closeTurn(turn);
  });

  test('each tool is its own way out, with its own words in What left this Mac', () => {
    assert.equal(purposeLabel('live:change_item'), 'Your chat changed an item on your list');
    assert.equal(purposeLabel('live:list_items'), 'Your chat read your list');
    // A row written under a tool change_item replaced still reads as it did.
    assert.equal(purposeLabel('live:move_item'), 'Your chat moved an item on your list');
    for (const exit of [
      'live:list_items',
      'live:change_item',
      'live:add_item',
      'live:merge_items',
      // Offered beside them in every chat turn (`scam-steps-tool.ts`, `note-tool.ts`).
      'live:scam_steps',
      'live:note',
      // A day gone by and app time, by date (`read-day-tool.ts`).
      'live:read_day',
      'live:app_time'
    ] as const)
      assert.match(purposeLabel(exit), /^Your chat /, exit);
  });

  test('list_items gives ids and who asked, with their words fenced', async () => {
    const turn = turnFor('What is on my list?');
    const got = await call(turn.token, 'list_items', {});
    assert.match(got.text, /id k-quince/);
    assert.match(got.text, /from Ines Varga/);
    // Someone else's words leave only fenced.
    assert.match(got.text, /<their_words_[0-9a-f]{24}>/);
    const rows = await (await memory()).db.query<{ purpose: string }>(`select purpose from egress`);
    assert.ok(rows.rows.some((r) => r.purpose === 'live:list_items'));
    closeTurn(turn);
  });
});

describe('a change acts by id, keeps the exact time, and has Undo', () => {
  test('a new due keeps the minutes and never who agreed', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-01T12:00:00') });
    const turn = turnFor('The quince is Sunday 13 Dec at 11.30 now, Ines said so.');
    const got = await call(turn.token, 'change_item', {
      id: 'k-quince',
      after: { due: '2026-12-13T11:30' }
    });
    assert.equal(got.error, false);
    const k = (await listRow('k-quince'))!;
    const at = new Date(k.due!);
    assert.equal(at.getHours(), 11);
    assert.equal(at.getMinutes(), 30);
    assert.equal(k.committed, false, 'a move is not a yes');
    assert.equal(k.confidence, 'heard', 'a move is not a confirmation');
    // The user's word on the slot, through the truth layer.
    const claims = await (await memory()).claims({ subjects: ['item:k-quince'] });
    assert.ok(claims.some((c) => c.slot === 'item.due' && c.source === 'you'));
    const shown = await cards();
    assert.equal(shown.length, 1);
    assert.equal(shown[0].tool, 'change_item');
    const year = new Date().getFullYear() === 2026 ? '' : ' 2026';
    assert.match(shown[0].text, new RegExp(`Moved .* to Sun 13 Dec${year}, 11:30 AM`));
    assert.equal(turn.list!.done[0].ids[0], 'k-quince');
    // Undo puts the date back and takes the card away.
    assert.equal(await unnote(CHAT, LINE, shown[0].id), true);
    const back = (await listRow('k-quince'))!;
    assert.equal(new Date(back.due!).toISOString(), '2026-12-12T10:00:00.000Z');
    assert.equal((await cards()).length, 0);
    closeTurn(turn);
  });

  test('a time named in another zone is kept as that instant', () => {
    const at = inZone('2026-12-08', 12, 0, 'America/New_York')!;
    assert.equal(at.toISOString(), '2026-12-08T17:00:00.000Z');
    const read = readToolDue('2026-12-08T12:00', 'America/New_York');
    assert.deepEqual(read, { due: { at: '2026-12-08T17:00:00.000Z' } });
    assert.ok('why' in readToolDue('2026-12-08T12:00', 'Nowhere/Atlantis'));
    assert.ok('why' in readToolDue('next week sometime'));
  });

  test('a new title is the job as the AI gave it, and keeps the item open', async () => {
    const turn = turnFor('Call the quince one "Prune the quince for Ines" please');
    const got = await call(turn.token, 'change_item', {
      id: 'k-quince',
      after: { title: 'Prune the quince for Ines' }
    });
    assert.equal(got.error, false);
    const k = (await listRow('k-quince'))!;
    assert.equal(k.title, 'Prune the quince for Ines');
    assert.equal(k.title_by, 'you');
    assert.equal(k.status, 'open');
    closeTurn(turn);
  });

  test('a maybe stays a question', async () => {
    const turn = turnFor("I never said yes to the pear stall, it's a maybe until I check.");
    await call(turn.token, 'change_item', { id: 'k-pears', after: { answer: 'maybe' } });
    const k = (await listRow('k-pears'))!;
    assert.equal(k.committed, false);
    assert.equal(k.status, 'open');
    closeTurn(turn);
  });

  test('a take with no words of theirs behind it waits on a card; their words make it', async () => {
    const turn = turnFor('What did Ines want with the quince?');
    const no = await call(turn.token, 'change_item', {
      id: 'k-quince',
      after: { holder: 'you', answer: 'yes' },
      because: "I'll prune it"
    });
    assert.equal(no.error, true);
    assert.equal(no.waiting, true);
    assert.equal((await listRow('k-quince'))!.committed, false);
    const [offer] = await cards();
    assert.equal(offer.waiting, true);
    assert.match(offer.text, /yours to do\?/);
    closeTurn(turn);
    const said = turnFor("That quince one's mine, leave it with me.");
    const yes = await call(said.token, 'change_item', {
      id: 'k-quince',
      after: { holder: 'you', answer: 'yes' },
      because: 'leave it with me'
    });
    assert.equal(yes.error, false);
    assert.equal((await listRow('k-quince'))!.committed, true);
    const made = (await cards()).find((c) => !c.waiting)!;
    assert.equal(made.because, 'leave it with me');
    closeTurn(said);
  });

  test('merge_items makes a promise and its twin one item, with Undo', async () => {
    const turn = turnFor('The pear whips are on there twice, they are the same thing.');
    const got = await call(turn.token, 'merge_items', { ids: ['k-whips', 'k-whips-2'] });
    assert.equal(got.error, false);
    assert.equal((await listRow('k-whips-2'))!.status, 'dismissed');
    assert.equal((await listRow('k-whips'))!.status, 'open');
    const [card] = await cards();
    await unnote(CHAT, LINE, card.id);
    assert.equal((await listRow('k-whips-2'))!.status, 'open');
    closeTurn(turn);
  });

  test('add_item puts the job on the list once, its title as the AI gave it', async () => {
    const turn = turnFor('Put on my list: send Tomas the stall rota by Friday 11 December.');
    const got = await call(turn.token, 'add_item', {
      title: 'Send Tomas the stall rota',
      due: '2026-12-11'
    });
    assert.equal(got.error, false);
    const rows = await (
      await memory()
    ).db.query<{ title: string; due_day: string }>(
      `select title, due_day::text as due_day from keepers where kind = 'remember' and id <> 'k-whips'`
    );
    assert.deepEqual(rows.rows, [{ title: 'Send Tomas the stall rota', due_day: '2026-12-11' }]);
    closeTurn(turn);
  });

  test('an item closed lately can be taken on again, and Undo closes it again', async () => {
    const closing = turnFor('The quince is done.');
    await call(closing.token, 'change_item', { id: 'k-quince', after: { status: 'done' } });
    closeTurn(closing);
    assert.equal((await listRow('k-quince'))!.status, 'done');
    await (await memory()).db.query('delete from chat_messages where id <> $1', [LINE]);
    await (await memory()).db.query(`update chat_messages set noted = null where id = $1`, [LINE]);
    const turn = turnFor("Sorry, the quince isn't done, I'll prune it Saturday after all");
    const got = await call(turn.token, 'change_item', {
      id: 'k-quince',
      after: { holder: 'you', answer: 'yes' }
    });
    assert.equal(got.error, false, got.text);
    assert.equal((await listRow('k-quince'))!.status, 'open');
    const card = (await cards()).find((c) => c.tool === 'change_item')!;
    assert.equal(await unnote(CHAT, LINE, card.id), true);
    assert.equal((await listRow('k-quince'))!.status, 'done');
    closeTurn(turn);
  });

  test('handed to someone else is not done: it waits on them', async () => {
    const turn = turnFor('Ines will prune the quince herself, so take that off me');
    const got = await call(turn.token, 'change_item', {
      id: 'k-quince',
      after: { holder: 'someone', holder_name: 'Ines' }
    });
    assert.equal(got.error, false);
    const row = await (
      await memory()
    ).db.query<{ status: string; waiting_on: string | null }>(
      `select status, waiting_on from keepers where id = 'k-quince'`
    );
    assert.equal(row.rows[0].status, 'open');
    assert.match(row.rows[0].waiting_on ?? '', /Ines/);
    closeTurn(turn);
  });

  test('taking an item on with holder "you" makes it theirs: it no longer waits on anyone', async () => {
    const db = (await memory()).db;
    await db.query(`update keepers set waiting_on = 'Ines Varga' where id = 'k-whips'`);
    const turn = turnFor('I am not waiting on Ines for the pear whips any more, I will order them');
    const got = await call(turn.token, 'change_item', { id: 'k-whips', after: { holder: 'you' } });
    assert.equal(got.error, false, got.text);
    const row = await db.query<{ status: string; waiting_on: string | null }>(
      `select status, waiting_on from keepers where id = 'k-whips'`
    );
    assert.deepEqual(row.rows[0], { status: 'open', waiting_on: null });
    closeTurn(turn);
  });

  test('top places an item, never names it: with no day it is for today', async () => {
    const said = "Put 'ring the cider press hire' on my list too, at the top.";
    const turn = turnFor(said);
    // The typed field, as the tool passes it; the title is never read for where it goes.
    const got = await addItem(
      turn.list!,
      { title: 'Ring the cider press hire', top: true },
      new Date(),
      { because: typedOf(said), turn }
    );
    assert.equal(got.notes.length, 0, got.notes.join(' '));
    const rows = await (
      await memory()
    ).db.query<{ title: string; due_day: string }>(
      `select title, due_day::text as due_day from keepers where kind = 'remember' and id <> 'k-whips'`
    );
    assert.deepEqual(rows.rows, [
      { title: 'Ring the cider press hire', due_day: dayOf(new Date()) }
    ]);
    closeTurn(turn);
  });
});

describe("only the user's own words change their list", () => {
  test('a draft offers the change on a card, and its button makes it with Undo', async () => {
    const said = 'Draft a reply to Ines saying the quince is done';
    const turn = turnFor(said);
    const got = await call(turn.token, 'change_item', {
      id: 'k-quince',
      after: { status: 'done' },
      said: 'in_a_draft'
    });
    assert.equal(got.error, true);
    assert.equal(got.waiting, true);
    assert.match(got.text, /Not changed yet/);
    assert.equal((await listRow('k-quince'))!.status, 'open');
    const [offer] = await cards();
    assert.equal(offer.waiting, true);
    assert.match(offer.text, /^Also mark .* done\?$/);
    closeTurn(turn);
    // Its button is the user's yes: the item closes, with its own card and Undo.
    const pressed = await moveToo(CHAT, LINE, offer.id);
    assert.equal(pressed.ok, true);
    assert.equal((await listRow('k-quince'))!.status, 'done');
    const [made] = await cards();
    assert.equal(made.waiting, undefined);
    assert.equal(await unnote(CHAT, LINE, made.id), true);
    assert.equal((await listRow('k-quince'))!.status, 'open');
  });

  /** The rows add_item made, beside the ones each test starts with. */
  const addedRows = async () =>
    (
      await (
        await memory()
      ).db.query<{ title: string; waiting_on: string | null }>(
        `select title, waiting_on from keepers where id not like 'k-%' order by title`
      )
    ).rows;

  test("the AI's add_item is the ask, however the user put it", async () => {
    // No "my list", no "remind me", no deadline word: the call and its because are the intent.
    for (const [said, title] of [
      [
        'Keep this between us: I am seeing a new orchard about a lease. But do help me remember the viewing is Monday 6 PM.',
        'Viewing of the new orchard'
      ],
      ['The pear wash needs topping up. Yes, add that.', 'Top up the pear wash'],
      ['Help me not forget the cider labels', 'Order the cider labels']
    ]) {
      const turn = turnFor(said);
      const got = await call(turn.token, 'add_item', { title });
      assert.equal(got.error, false, `${said}: ${got.text}`);
      closeTurn(turn);
    }
    assert.deepEqual(
      (await addedRows()).map((r) => r.title),
      ['Order the cider labels', 'Top up the pear wash', 'Viewing of the new orchard']
    );
  });

  test('words only quoted, or none given, add nothing: each is offered on a card', async () => {
    for (const [said, because] of [
      ['"Order the cider labels"', 'Order the cider labels'],
      ['Is the cider label order on my list?', undefined]
    ] as const) {
      const turn = turnFor(said);
      const got = await call(turn.token, 'add_item', {
        title: 'Order the cider labels',
        because: because ?? ''
      });
      assert.equal(got.error, true, said);
      assert.equal(got.waiting, true, said);
      closeTurn(turn);
    }
    assert.deepEqual(await addedRows(), []);
    // One card per change asked, however often it was asked.
    assert.equal((await cards()).filter((c) => c.waiting).length, 1);
  });

  test('a thing the user waits on someone for is added under Waiting on them', async () => {
    const turn = turnFor("I'm waiting on Lotte for the hedge quote");
    const got = await call(turn.token, 'add_item', {
      title: 'Hedge quote from Lotte',
      waiting_on: 'Lotte'
    });
    assert.equal(got.error, false, got.text);
    assert.match(got.text, /waiting on Lotte/);
    assert.deepEqual(await addedRows(), [{ title: 'Hedge quote from Lotte', waiting_on: 'Lotte' }]);
    const card = (await cards()).find((c) => c.tool === 'add_item')!;
    assert.match(card.text, /^Waiting on Lotte/);
    // Undo takes it off again.
    assert.equal(await unnote(CHAT, LINE, card.id), true);
    const left = await (
      await memory()
    ).db.query<{ status: string }>(`select status from keepers where id not like 'k-%'`);
    assert.ok(left.rows.every((r) => r.status !== 'open'));
    closeTurn(turn);
  });

  test('the same job is asked about only when the AI names it by id; an unknown id adds nothing', async () => {
    const said = 'Add ordering the whips for the pear row to my list';
    const turn = turnFor(said);
    const typed = typedOf(said);
    // No id named: added, and no Join is asked, whatever the words share.
    const alone = await addItem(turn.list!, { title: 'Order the pear whips' }, new Date(), {
      because: typed,
      turn
    });
    assert.equal(alone.notes.length, 0, alone.notes.join(' '));
    assert.equal((await cards()).filter((c) => c.waiting).length, 0);
    // Named by id: added, and "Same as …? Join" waits for the press.
    await addItem(
      turn.list!,
      { title: 'Get the pear whips ordered', same_as: 'item:k-whips' },
      new Date(),
      { because: typed, turn }
    );
    const join = (await cards()).filter((c) => c.waiting);
    assert.equal(join.length, 1);
    assert.match(join[0].text, /^Same as "Order two pear whips"\? Join/);
    // An id it was not given is refused, and nothing is added.
    const before = (await addedRows()).length;
    const no = await addItem(
      turn.list!,
      { title: 'Order whips again', same_as: 'k-nothing' },
      new Date(),
      { because: typed, turn }
    );
    assert.match(no.notes[0], /no open item on the list has the id k-nothing/);
    assert.equal((await addedRows()).length, before);
    closeTurn(turn);
  });
});

describe('the list keeps what was said', () => {
  test('Not on it retires a yes given in the conversation, and Another day never says they agreed', async () => {
    const { answer } = await import('../src/lib/server/watch/keepers.ts');
    const db = (await memory()).db;
    await db.query(`update keepers set reply_id = 'm-yes', committed = true where id = 'k-pears'`);
    await answer(db, 'k-pears', 'uncommit');
    const k = (await listRow('k-pears'))!;
    assert.equal(k.status, 'dismissed');
    assert.equal(k.committed, false);
    await answer(db, 'k-quince', 'move', '2026-12-14');
    const q = (await listRow('k-quince'))!;
    assert.equal(q.confidence, 'heard');
    assert.equal(q.committed, false);
  });
});

describe('what a chat says reaches the item it is about', () => {
  test('a change says the date the item has now, "no date" included, so an answer never gives one it lacks', async () => {
    const turn = turnFor('The whips are for the north orchard row now');
    const got = await call(turn.token, 'change_item', {
      id: 'k-whips',
      after: { title: 'Order two pear whips for the north row' }
    });
    assert.equal(got.error, false);
    assert.match(got.text, /now renamed; no date; under You're on it/);
    const moved = await call(turn.token, 'change_item', {
      id: 'k-quince',
      after: { title: 'Prune the quince with Ines' }
    });
    assert.match(moved.text, /now renamed; due Sat 12 Dec/);
    closeTurn(turn);
  });

  test('learning off or unset refuses an automatic note while a single user save has Undo', async () => {
    const mem = await memory();
    const said = 'I finished the pruning course today';
    for (const choice of [false, null] as const) {
      if (choice === null)
        await mem.db.query('delete from settings where key = $1', [LEARN_SETTING]);
      else await mem.setSetting(LEARN_SETTING, choice);
      const turn = turnFor(said);
      const refused = await call(turn.token, 'note', { text: said });
      assert.equal(refused.error, true);
      assert.match(refused.text, /Remember This/);
      assert.equal(notesOf(turn).length, 0);
      closeTurn(turn);
      const post = (body: object) => ({
        request: new Request('http://localhost/', {
          method: 'POST',
          body: JSON.stringify(body)
        })
      });
      const kept = await (
        await pressRemember(
          post({ kind: 'note', typed: true, text: said }) as Parameters<typeof pressRemember>[0]
        )
      ).json();
      assert.equal(kept.told, true);
      assert.ok(kept.undo);
      const undone = await (
        await undoRemember(post({ undo: kept.undo }) as Parameters<typeof undoRemember>[0])
      ).json();
      assert.equal(undone.ok, true);
      assert.equal(await mem.getSetting(LEARN_SETTING), choice);
    }
  });

  test('a telling names the item it changes: Uuli gives it back as it stands, and only change_item changes it', async () => {
    // The item is Tomas's ask, so his words reached the AI this turn: the change waits on a card
    // (2026-12-10_after-someone-elses-words-every-change-waits.md).
    const said = "Tomas is covering the pear stall himself, so that one's not mine";
    const turn = turnFor(said);
    const got = await call(turn.token, 'note', {
      text: 'Tomas is covering the pear stall himself.',
      about: ['Tomas Reid'],
      items: ['k-pears', 'item:k-nothing']
    });
    assert.equal(got.error, false);
    assert.match(got.text, /id k-pears \[/);
    assert.match(got.text, /change it now with change_item by its id/);
    assert.match(got.text, /No open item on their list has the id k-nothing/);
    // The note itself changed nothing on the list.
    assert.equal((await listRow('k-pears'))!.waiting_on ?? null, null);
    const changed = await call(turn.token, 'change_item', {
      id: 'k-pears',
      after: { holder: 'someone', holder_name: 'Tomas Reid' }
    });
    assert.match(changed.text, /^Not changed yet: Someone else's words/);
    assert.equal((await listRow('k-pears'))!.waiting_on ?? null, null);
    closeTurn(turn);
  });

  test('a telling about no one that names no item answers as before', async () => {
    const turn = turnFor('I finished the pruning course today');
    const got = await call(turn.token, 'note', { text: 'I finished the pruning course today.' });
    assert.equal(got.error, false);
    assert.doesNotMatch(got.text, /change_item/);
    closeTurn(turn);
  });

  test('merge_items keeps the title the user set, whichever item stays', async () => {
    const turn = turnFor(
      'Call the quince one "Prune the quince for Ines" and it is the same as the pears'
    );
    await call(turn.token, 'change_item', {
      id: 'k-quince',
      after: { title: 'Prune the quince for Ines' }
    });
    const got = await call(turn.token, 'merge_items', { ids: ['k-pears', 'k-quince'] });
    assert.equal(got.error, false);
    assert.equal((await listRow('k-pears'))!.title, 'Prune the quince for Ines');
    assert.equal((await listRow('k-quince'))!.status, 'dismissed');
    const card = (await cards()).find((c) => c.tool === 'merge_items')!;
    assert.match(card.text, /^One item on your list: "Prune the quince for Ines"/);
    assert.ok(await unnote(CHAT, LINE, card.id));
    assert.equal(
      (await listRow('k-pears'))!.title,
      'Any chance you can cover the pear stall Thursday 9 till 1?'
    );
    closeTurn(turn);
  });
});

test('a progress tool belongs to its live turn and returns no chat text', async () => {
  const turn = turnFor('Check a report');
  try {
    const tools = async () => JSON.stringify(await (await rpc(turn.token, 'tools/list')).json());
    assert.doesNotMatch(await tools(), /share_update/);
    const posts: string[] = [];
    turn.shareUpdate = (text) => {
      posts.push(text);
      return true;
    };
    assert.match(await tools(), /share_update/);
    const result = await call(turn.token, 'share_update', { text: 'One section is complete.' });
    assert.equal(result.error, false);
    assert.deepEqual(posts, ['One section is complete.']);
    assert.doesNotMatch(result.text, /One section/);
  } finally {
    closeTurn(turn);
  }
});

test('headless providers can ask for a decision through the current turn only', async () => {
  for (const cli of ['agy', 'grok'] as const) {
    const turn = turnFor('Choose a build target', { cli });
    try {
      const tools = async () => JSON.stringify(await (await rpc(turn.token, 'tools/list')).json());
      assert.doesNotMatch(await tools(), /ask_question/);
      turn.ask = async (questions) =>
        questions[0].question === 'Which target?' ? [['Mobile']] : null;
      assert.match(await tools(), /ask_question/);
      const result = await call(turn.token, 'ask_question', {
        question: 'Which target?',
        options: ['Mac', 'Mobile']
      });
      assert.equal(result.error, false);
      assert.match(result.text, /Mobile/);
      const denied = await call(turn.token, 'ask_question', { question: 'Another target?' });
      assert.equal(denied.error, true);
    } finally {
      closeTurn(turn);
    }
  }
});

for (const cli of ['agy', 'grok'] as const)
  test(
    'the HTTP endpoint keeps a pending provider question alive and delivers its sole reply · ' +
      cli,
    { timeout: 20_000 },
    async (t) => {
      const { POST } = await import('../src/routes/mcp/local/+server.ts');
      const turn = turnFor('Choose a target', { cli });
      let asked = 0;
      const started = Promise.withResolvers<void>();
      const choice = Promise.withResolvers<string[][]>();
      turn.ask = () => {
        asked++;
        started.resolve();
        return choice.promise;
      };
      t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
      try {
        const request = new Request('http://127.0.0.1/mcp/local', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            authorization: 'Bearer ' + turn.token,
            'mcp-protocol-version': '2025-06-18'
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 99,
            method: 'tools/call',
            params: {
              name: 'ask_question',
              arguments: { question: 'Which target?' },
              _meta: { progressToken: 77 }
            }
          })
        });
        const pending = POST({ request } as Parameters<typeof POST>[0]);
        await started.promise;
        t.mock.timers.tick(15000);
        const response = await pending;
        assert.equal(response.headers.get('content-type'), 'text/event-stream');
        const stream = response.text();
        if (cli === 'agy') {
          t.mock.timers.tick(110_000 - 15_000);
          await stream; // The receipt closes HTTP at 110s while the question stays open.
        }
        t.mock.timers.tick(15 * 60_000);
        choice.resolve([['Mobile']]);
        const events = (await stream)
          .split('\n')
          .filter((line) => line.startsWith('data: '))
          .map((line) => JSON.parse(line.slice(6)));
        const reply = events.pop();
        assert.equal(reply.id, 99);
        const answer = reply.result.content[0].text;
        if (cli === 'agy') {
          // A long Antigravity call returns a receipt before the transport
          // deadline. Polling delivers the same answer once, without re-asking.
          assert.equal(reply.result._meta['uuli/outcome'], 'waiting');
          const receipt = /receipt ([0-9a-f-]{36})/.exec(answer)?.[1];
          assert.ok(receipt);
          const collect = () => call(turn.token, 'wait_for_review', { receipt });
          const result = await collect();
          assert.equal(result.error, false);
          assert.match(result.text, /Mobile/);
          assert.equal((await collect()).error, true);
        } else assert.match(answer, /Mobile/);
        assert.equal(asked, 1);
        assert.ok(events.length > 1);
        assert.ok(
          events.every(
            (e) => e.method === 'notifications/progress' && e.params.progressToken === 77
          )
        );
      } finally {
        choice.resolve([]);
        closeTurn(turn);
      }
    }
  );

test('invalid options are correctable and question time is outside the idle clock', async () => {
  const turn = turnFor('Pick a shape', { cli: 'grok' });
  let paused = false;
  turn.pauseIdle = () => {
    paused = true;
    return () => {
      paused = false;
    };
  };
  turn.ask = async () => {
    assert.ok(paused);
    return [['Round']];
  };
  try {
    const invalid = await call(turn.token, 'ask_question', {
      question: 'Shape?',
      options: ['Round', 'Round']
    });
    assert.equal(invalid.error, true);
    assert.match(invalid.text, /distinct/);
    const calls = turn.calls;
    const result = await call(turn.token, 'ask_question', {
      question: 'Shape?',
      options: ['Round', 'Square']
    });
    assert.equal(result.error, false);
    assert.equal(turn.calls, calls + 1);
    assert.equal(paused, false);
  } finally {
    closeTurn(turn);
  }
});
