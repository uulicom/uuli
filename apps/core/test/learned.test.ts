// Learning from chats: a chat asks the user's AI for what they told it about themselves only when
// it may, keeps a line only when it is their own words and every guard lets it through, and every
// way out (Undo, Remove, turning learning off) takes the words with it. Deleting the chat keeps
// them, and no other copy of its title. The AI app is the repo's stand-in; every message and line
// here is made up.
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, mock, test } from 'node:test';
import type { Line } from './taught-seed.ts';
import type { Claim, EventId, Reveal } from '@uuli/contract';
import { emptyMemory, useThrowawayHome } from './home.ts';
import { DIM, axis } from './fake-embed.ts';
import { call as mcp } from './mcp-call.ts';

useThrowawayHome('learned');
// No login shell, so nothing finds a real AI app on this Mac.
process.env.SHELL = '/usr/bin/true';

const { memory } = await import('@uuli/memory');

/** A told line said today, with its time: "They told Uuli (today, 9:05 AM): <words>". */
const toldToday = (line: string, words: string): boolean =>
  /^They told Uuli \(today, \d{1,2}(:\d\d)? [AP]M\): /.test(line) && line.endsWith(`): ${words}`);
const { embedOne, useEmbedder } = await import('@uuli/models');
const { useCliRunner } = await import('../src/lib/server/ai/run.ts');
const { answerQuestion, chatPrompt } = await import('../src/lib/server/ask.ts');
const { createChat, say: sayOnly, deleteChat } = await import('../src/lib/server/chats.ts');
const { topicsDefault, topicsOn } = await import('./topics-on.ts');
const { correctAnswer } = await import('../src/lib/server/corrections.ts');
const { notRight } = await import('../src/lib/server/truth/bind.ts');
const { standing } = await import('../src/lib/server/truth/now.ts');
const { claimFor, seedBeliefs } = await import('./claims-seed.ts');
const { claimByHandle } = await import('../src/lib/server/truth/bind.ts');
const { toldHandle } = await import('../src/lib/server/truth/formed.ts');
const { nearestClaims } = await import('../src/lib/server/truth/near.ts');
const {
  LEARNED_BY,
  learningOn,
  setLearning,
  confirmLearned,
  keepTelling,
  learnedList,
  undoLearned
} = await import('../src/lib/server/learned.ts');

/** The longest message a chat once learned from, as the seed below keeps to. */
const LEARN_MAX_CHARS = 600;

/**
 * The lines a chat once learned, kept as chats kept them before 9 Dec 2026 (`keepTelling`). No
 * check of words runs now: a chat no longer learns lines, so these only seed what Uuli still holds.
 */
async function seedLines(
  candidates: { statement: string; kind: string; quote: string }[],
  at: { chat: string; message: string; text?: string }
) {
  const kept: { id: string; statement: string; event: string }[] = [];
  for (const c of candidates) {
    const k = await keepTelling(c, at);
    if (k) kept.push(k);
  }
  return kept;
}
const learnedRoute = await import('../src/routes/api/learned/+server.ts');
const chatRoute = await import('../src/routes/api/chats/[id]/+server.ts');
const askRoute = await import('../src/routes/api/ask/+server.ts');
const { fakeCli } = await import('./fake-cli.ts');
const { access, seedTaught } = await import('./taught-seed.ts');
const { recall } = await import('../src/lib/server/recall/index.ts');
const { openGate } = await import('../src/lib/server/gate/index.ts');
const { RECALL_BUDGET } = await import('../src/lib/server/recall/budget.ts');
const { GUESS_MARK } = await import('../src/lib/server/picture/guess.ts');
const { toldSection } = await import('../src/lib/server/told.ts');

// The stand-in embedder gives every text its own direction, so nothing is near anything else,
// except the texts a test puts on one shared direction to make a rule mean a line.
const VEGETARIAN = axis(0);
const RUNNING = axis(1);
const WOODWORK = axis(2);
const NIGHTS = axis(3);
const near = new Map<string, number[]>([
  ['plant-based eating', VEGETARIAN],
  ["You're vegetarian", VEGETARIAN],
  ['running', RUNNING],
  ['You run every morning', RUNNING],
  ['woodworking', WOODWORK],
  ['I build tables in my garage', WOODWORK],
  ['graveyard shift', NIGHTS],
  ['You work nights', NIGHTS]
]);
const own = new Map<string, number[]>();
const vectorOf = (text: string) => {
  const set = near.get(text);
  if (set) return set;
  // Texts past the last free direction share one: none of them is a rule a test saves.
  if (!own.has(text)) own.set(text, axis(Math.min(10 + own.size, DIM - 1)));
  return own.get(text)!;
};
/**
 * A told or learned line as What you told Uuli holds it, by its handle: heard while the chat's
 * claim stands, confirmed once the user made it theirs, corrected once they replaced it, ended,
 * or null when it is gone. Its kind and when it was last told come from its newest telling.
 */
async function lineOf(handle: string) {
  const mem = await memory();
  const cs = (await mem.claims({ handles: [handle] })).filter(
    (c) => c.status !== 'undone' && c.status !== 'retired'
  );
  const live = (c: Claim) => c.status === 'standing' || c.status === 'contested';
  const c =
    cs.find((x) => x.source === 'you' && live(x)) ??
    cs.find((x) => live(x)) ??
    cs.find((x) => x.status === 'ended') ??
    cs.findLast((x) => x.status === 'superseded');
  if (!c) return null;
  const status = live(c)
    ? c.source === 'you'
      ? 'confirmed'
      : 'heard'
    : c.status === 'ended'
      ? 'ended'
      : 'corrected';
  const told = (await mem.events({ sources: ['you'], kinds: ['learned'] })).filter((e) =>
    c.evidence.includes(e.id as EventId)
  );
  const newest = told.at(-1);
  return {
    id: handle,
    status,
    statement: c.text,
    kind: typeof newest?.body.kind === 'string' ? newest.body.kind : null,
    evidence: c.evidence,
    receipts: c.receipts,
    since: c.validFrom ?? c.saidAt,
    lastConfirmed: newest?.at ?? c.saidAt
  };
}

/** The lines a chat learned that stand as the chat's, oldest first. */
async function learnedBeliefs() {
  const held = await standing({ sources: [LEARNED_BY], slots: [null] });
  return (await Promise.all(held.map((c) => lineOf(c.handle ?? c.id)))).flatMap((l) =>
    l ? [l] : []
  );
}

/**
 * A chat turn, then the lines a chat once learned from it (`lines`), kept through `seedLines`
 * with learning's own limits: on, and a short message. A chat no longer learns lines from its
 * answer (the note tool keeps what the user tells, as their own words), so these tests seed the
 * lines Uuli still holds from before and check how they are kept, shown and taken back.
 */
function sayLearning(linesNow: () => { statement: string; kind: string; quote: string }[]) {
  return async (chat: string, text: string) => {
    const said = await sayOnly(chat, text);
    if (!said) return said;
    const r = await (
      await memory()
    ).db.query<{ id: string }>(
      `select id from chat_messages where chat_id = $1 and role = 'you' order by created_at desc limit 1`,
      [chat]
    );
    const may = (await learningOn()) && text.length <= LEARN_MAX_CHARS && !!r.rows[0];
    const learned = may ? await seedLines(linesNow(), { chat, message: r.rows[0].id, text }) : [];
    return { ...said, learned };
  };
}

describe('learning from chats', () => {
  before(() => useEmbedder(async (texts) => texts.map(vectorOf)));
  after(() => useEmbedder(null));

  // The user's AI app: a schema answer holds `lines` as what it says the user told it.
  let lines: Line[] = [];
  const say = sayLearning(() => lines);
  const ai = fakeCli((run) =>
    run.args.includes('--json-schema')
      ? { value: { answer: 'Noted.', learned: lines } }
      : { text: 'Noted.' }
  );
  before(() => useCliRunner(ai.runner));
  after(() => useCliRunner(null));

  const hasSchema = (args: string[]) => args.includes('--json-schema');
  const lastRun = () => {
    const run = ai.runs.at(-1);
    assert.ok(run, 'the AI app was called');
    return run;
  };

  // Each test starts with an AI chosen, its tools off, learning on and nothing learned yet.
  beforeEach(async () => {
    lines = [];
    await (await memory()).setSetting('access', access(false));
    await setLearning({ on: true, removeAll: true });
    // What the user told Uuli in one test is not listed in the next.
    await (await memory()).db.query(`delete from claims where source = 'you'`);
  });
  // A test that sets the time gives the real clock back even when it fails part way.
  afterEach(() => mock.timers.reset());

  const learnedEvents = async () =>
    (await memory()).events({ sources: ['you'], kinds: ['learned'] });

  /** "Not right?" on a learned line's claim, with the user's words in its place. */
  const correctLine = async (id: string, words: string) => {
    const line = await claimByHandle(id);
    assert.ok(line, `a claim stands for ${id}`);
    await notRight(line.id, { words });
  };
  /** Whether a claim still stands under a line's id. */
  const stands = async (id: string) => (await standing({ handles: [id] })).length > 0;
  /** Whether the user's own words stand as their claim. */
  const yoursStand = async (words: string) =>
    (await standing({ sources: ['you'] })).some((c) => c.words === words);

  const saveRule = async (id: string, kind: 'never_say' | 'never_store', phrase: string) =>
    (await memory()).saveGuardrail(
      { id, kind, phrase, builtin: false, enabled: true },
      await embedOne(phrase)
    );

  const json = (body: unknown) => ({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
  const learned = (body: unknown) =>
    learnedRoute.POST({
      request: new Request('http://127.0.0.1/api/learned', json(body))
    } as Parameters<typeof learnedRoute.POST>[0]);

  test('Remove takes a line and its words out of the log', async () => {
    const chat = await createChat({});
    lines = [{ statement: "You're a night owl", kind: 'trait', quote: "I'm a night owl" }];
    const said = await say(chat.id, "I'm a night owl, always have been");
    assert.equal(said?.learned.length, 1);
    assert.equal((await learnedEvents()).length, 1);

    const res = await learned({ action: 'remove', ids: [said!.learned[0].id] });

    assert.equal(res.status, 200);
    assert.equal(await lineOf(said!.learned[0].id), null);
    assert.deepEqual(await learnedEvents(), []);
  });

  test('Undo on a Learned takes back only that turn: new lines go, a line taught before stays as it was', async () => {
    const mem = await memory();
    const undo = (said: Awaited<ReturnType<typeof say>>) =>
      learned({ action: 'undo', events: said!.learned.map((l) => l.event) });

    // A new line, then Undo: the line and its event are gone.
    const first = await createChat({ title: 'Mornings' });
    lines = [{ statement: "You're a night owl", kind: 'trait', quote: "I'm a night owl" }];
    const owl = await say(first.id, "I'm a night owl, always have been");
    assert.equal((await undo(owl)).status, 200);
    assert.equal(await lineOf(owl!.learned[0].id), null);
    assert.deepEqual(await learnedEvents(), []);

    // A line taught before, confirmed or not, said again in another chat, then Undo: the earlier
    // event, the status, the kind, the date and the receipt are what they were before the repeat.
    for (const confirmed of [true, false]) {
      await setLearning({ on: true, removeAll: true });
      lines = [{ statement: 'You keep bees', kind: 'habit', quote: 'I keep bees' }];
      const taught = await say(first.id, 'I keep bees on the roof');
      const id = taught!.learned[0].id;
      if (confirmed) assert.equal((await learned({ action: 'confirm', id })).status, 200);
      const before = await lineOf(id);

      const again = await createChat({ title: 'Weekend' });
      lines = [{ statement: 'You keep bees', kind: 'trait', quote: 'I keep bees' }];
      // The repeat must carry a later date than the first telling, so Undo has one to put back.
      await new Promise((done) => setTimeout(done, 5));
      const repeat = await say(again.id, 'I keep bees, two hives now');
      assert.equal(repeat?.learned[0].id, id);
      const repeated = await lineOf(id);
      assert.equal(repeated?.evidence.length, 2);
      assert.notEqual(repeated?.lastConfirmed, before?.lastConfirmed);
      // The user's own line names no chat, so only the chat's line takes the new receipt.
      if (!confirmed) assert.notDeepEqual(repeated?.receipts, before?.receipts);
      assert.equal(repeated?.kind, 'trait');

      assert.equal((await undo(repeat)).status, 200);

      const after = await lineOf(id);
      assert.deepEqual(after?.evidence, [taught!.learned[0].event]);
      assert.equal(after?.status, confirmed ? 'confirmed' : 'heard');
      assert.equal(after?.kind, before?.kind);
      assert.equal(after?.lastConfirmed, before?.lastConfirmed);
      assert.deepEqual(after?.receipts, before?.receipts);
      assert.deepEqual(
        (await learnedEvents()).map((e) => e.id),
        [taught!.learned[0].event]
      );
    }

    // Two new lines in one turn, then Undo: both go, and the line taught before stays.
    lines = [
      { statement: 'You speak Portuguese', kind: 'fact', quote: 'I speak Portuguese' },
      { statement: 'You cycle to work', kind: 'habit', quote: 'I cycle to work' }
    ];
    const two = await say(first.id, 'I speak Portuguese and I cycle to work');
    assert.equal(two?.learned.length, 2);
    assert.equal((await undo(two)).status, 200);
    assert.deepEqual(
      (await learnedBeliefs()).map((b) => b.statement),
      ['You keep bees']
    );
    assert.equal((await learnedEvents()).length, 1);

    // An id that is not a learned event changes nothing.
    assert.equal((await learned({ action: 'undo', events: ['you:learned:nope'] })).status, 404);
    assert.equal((await learnedEvents()).length, 1);
  });

  test('deleting a chat deletes its messages and keeps every line it taught, with each telling', async () => {
    const mem = await memory();
    const c1 = await createChat({});
    const c2 = await createChat({});
    lines = [{ statement: 'You keep bees', kind: 'habit', quote: 'I keep bees' }];
    const one = await say(c1.id, 'I keep bees on the roof');
    await new Promise((done) => setTimeout(done, 5));
    await say(c2.id, 'I keep bees, two hives');
    const id = one!.learned[0].id;
    const told = await lineOf(id);
    const events = await learnedEvents();
    assert.equal(events.length, 2);
    const newest = events.find((e) => e.body.chat === c2.id)!;

    await deleteChat(c1.id);
    await deleteChat(c2.id);

    const { rows } = await mem.db.query<{ n: number }>(
      `select count(*)::int as n from chat_messages where chat_id = any($1)`,
      [[c1.id, c2.id]]
    );
    assert.equal(rows[0].n, 0);
    const kept = await lineOf(id);
    assert.match(kept?.receipts[0]?.detail ?? 'no line', DATED);
    assert.deepEqual(kept, { ...told, receipts: await chatFrom(newest.at) });
    assert.deepEqual(await learnedEvents(), events);
  });

  // After a turn is undone, a line is what the tellings left say: nothing of the undone turn stays
  // in it, in whatever order they go. Deleting a chat changes no line but the chat's name in its
  // receipt.
  const BEES = toldHandle('You keep bees', 'chat');
  const deleteChat = (chat: string) =>
    chatRoute.DELETE({ params: { id: chat } } as Parameters<typeof chatRoute.DELETE>[0]);
  const undoTurn = (said: Awaited<ReturnType<typeof say>>) =>
    learned({ action: 'undo', events: said!.learned.map((l) => l.event) });
  /** One telling of the bees line, later than the one before it, so each has its own date. */
  const tellBees = async (
    chat: string,
    text: string,
    statement = 'You keep bees',
    kind = 'habit'
  ) => {
    lines = [{ statement, kind, quote: 'I keep bees' }];
    await new Promise((done) => setTimeout(done, 5));
    const said = await say(chat, text);
    assert.equal(said?.learned[0]?.id, BEES);
    return said;
  };
  /** "A chat from 24 Nov": a deleted chat in a receipt, named by a day. */
  const DATED = /^A chat from \d{1,2} [A-Z][a-z]+$/;
  /**
   * The receipt of a line whose newest telling, at `at`, was in a chat since deleted. The day's
   * module is loaded where it is used, so the rest of this file still runs on a commit without it.
   */
  const chatFrom = async (at: string) => {
    const { toldDay } = await import('../src/lib/told-day.ts');
    return [{ source: 'chat', detail: `A chat from ${toldDay(at)}` }];
  };
  /**
   * The tables in memory with a row holding this text, sorted. The user's own words, which deleting
   * the chat keeps, are left out by their place: a learned line's quote in its `learned` event, the
   * words of a That's wrong in its `correction` events, and in claims the user's own words (`words`,
   * and the text of a claim by `you`, which is those words). A copy of a title
   * anywhere else (a receipt, a chat, any other column or event) is found.
   */
  const tablesHolding = async (text: string) => {
    const mem = await memory();
    const { rows: tables } = await mem.db.query<{ name: string }>(
      `select table_name as name from information_schema.tables
       where table_schema = 'public' and table_type = 'BASE TABLE'`
    );
    const ownWordsOut: Record<string, string> = {
      events: `case t.kind
         when 'learned' then jsonb_set(to_jsonb(t), '{body}', t.body - 'quote')
         when 'correction' then jsonb_set(to_jsonb(t), '{body}', t.body - 'words')
         else to_jsonb(t) end`,
      // A claim keeps the user's own words as its words, and as its text when it is theirs.
      claims: `to_jsonb(t) - 'words' - (case when t.source = 'you' then 'text' else '' end)`
    };
    // A row reads as JSON text, which escapes quotes and backslashes; LIKE then reads `%`, `_` and
    // `\` as its own, so those are escaped too, or a title holding them would never be found.
    const asJson = JSON.stringify(text).slice(1, -1);
    const pattern = `%${asJson.replace(/[\\%_]/g, '\\$&')}%`;
    const found: string[] = [];
    for (const { name } of tables) {
      const { rows } = await mem.db.query<{ n: number }>(
        `select count(*)::int as n from "${name}" t
         where (${ownWordsOut[name] ?? 'to_jsonb(t)'})::text like $1`,
        [pattern]
      );
      if (rows[0].n) found.push(name);
    }
    return found.sort();
  };
  const chatTitle = async (chat: string) =>
    (
      await (
        await memory()
      ).db.query<{ title: string }>(`select title from chats where id = $1`, [chat])
    ).rows[0].title;

  test('a line is dated by its telling, and a repeat logs no other chat in its event', async () => {
    const c1 = await createChat({});
    const c2 = await createChat({});
    const first = await tellBees(c1.id, 'I keep bees on the roof');
    const told = await lineOf(BEES);
    const [event] = await learnedEvents();
    const repeat = await tellBees(c2.id, 'I keep bees, two hives now');
    const logged = (await learnedEvents()).find((e) => e.id === repeat!.learned[0].event);

    assert.ok(!JSON.stringify(logged?.body).includes(await chatTitle(c1.id)));
    assert.equal(first!.learned[0].event, event.id);
    assert.equal(told?.since, event.at);
    assert.equal(told?.lastConfirmed, event.at);
  });

  test("a line kept after its chat is deleted keeps its words, its That's me and its telling", async () => {
    const mem = await memory();
    const chat = await createChat({});
    await tellBees(chat.id, 'I keep bees on the roof');
    assert.equal((await learned({ action: 'confirm', id: BEES })).status, 200);
    const before = await lineOf(BEES);
    const events = await learnedEvents();

    await deleteChat(chat.id);

    // Their own line names no chat; the chat's line it replaced now names the day instead.
    assert.deepEqual(await lineOf(BEES), before);
    const [chats] = (await mem.claims({ handles: [BEES] })).filter((c) => c.source === LEARNED_BY);
    assert.match(chats?.receipts[0]?.detail ?? 'no line', DATED);
    assert.deepEqual(chats.receipts, await chatFrom(events[0].at));
    assert.deepEqual(await learnedEvents(), events);
    const { rows } = (await (await learnedRoute.GET()).json()) as {
      rows: { id: string; words: string; status: string }[];
    };
    assert.deepEqual(
      rows.map(({ id, words, status }) => ({ id, words, status })),
      [{ id: BEES, words: 'You keep bees', status: 'confirmed' }]
    );
  });

  test("a That's wrong made in a chat stays after the chat is deleted, listed with Remove", async () => {
    const mem = await memory();
    const chat = await createChat({});
    const asked = await say(chat.id, 'How do I spend my mornings?');
    await correctAnswer(asked!.reply.id, 'I swim, I do not cycle');
    const yours = toldHandle('I swim, I do not cycle');

    await deleteChat(chat.id);

    const { rows } = (await (await learnedRoute.GET()).json()) as {
      rows: { id: string; by: string; words: string }[];
    };
    assert.deepEqual(
      rows.map(({ id, by, words }) => ({ id, by, words })),
      [{ id: yours, by: 'you', words: 'I swim, I do not cycle' }]
    );
    assert.equal((await learned({ action: 'remove', ids: [yours] })).status, 200);
    assert.equal(await lineOf(yours), null);
  });

  test('Remove on What matters takes a line whose chat was deleted, with its events', async () => {
    const mem = await memory();
    const chat = await createChat({});
    await tellBees(chat.id, 'I keep bees on the roof');
    await deleteChat(chat.id);

    assert.equal((await learned({ action: 'remove', ids: [BEES] })).status, 200);

    assert.equal(await lineOf(BEES), null);
    assert.deepEqual(await learnedEvents(), []);
  });

  test('a line whose chat was deleted opens the newest chat still kept that told it, and none when none is', async () => {
    const c1 = await createChat({ title: 'Roof' });
    const c2 = await createChat({ title: 'Hives' });
    await tellBees(c1.id, 'I keep bees on the roof');
    await tellBees(c2.id, 'I keep bees, two hives now');
    const row = async () => {
      const { rows } = (await (await learnedRoute.GET()).json()) as {
        rows: { id: string; chat: string | null }[];
      };
      return rows.find((r) => r.id === BEES);
    };
    assert.equal((await row())?.chat, c2.id);

    await deleteChat(c2.id);
    assert.equal((await lineOf(BEES))?.evidence.length, 2);
    assert.equal((await row())?.chat, c1.id);

    await deleteChat(c1.id);
    const left = await row();
    assert.ok(left, 'the line is still listed');
    assert.equal(left.chat, null);
  });

  // The day What you told Uuli shows beside a learned line and the chat it opens come from one
  // telling. Each telling is made at a time the test sets, never the real clock's, and in time
  // order.
  const BEES_LINE: Line = { statement: 'You keep bees', kind: 'habit', quote: 'I keep bees' };
  const TOMATOES_LINE: Line = {
    statement: 'You grow tomatoes',
    kind: 'habit',
    quote: 'I grow tomatoes'
  };
  const TOMATOES = toldHandle(TOMATOES_LINE.statement, 'chat');
  /** One telling of `line` in `chat` at `now`, an ISO 8601 time. */
  const tellAt = async (chat: string, now: string, line: Line = BEES_LINE) => {
    lines = [line];
    mock.timers.reset();
    mock.timers.enable({ apis: ['Date'], now: Date.parse(now) });
    const said = await say(chat, `${line.quote}, more than ever`);
    mock.timers.reset();
    assert.equal(said?.learned[0]?.id, toldHandle(line.statement, 'chat'));
  };
  /** The rows of What you told Uuli, through the route the page reads. */
  const toldRows = async () =>
    (
      (await (await learnedRoute.GET()).json()) as {
        rows: { id: string; chat: string | null; at: string }[];
      }
    ).rows;
  /** The chat a learned line opens on What matters and the day shown beside it. */
  const shown = async (id: string) => {
    const row = (await toldRows()).find((r) => r.id === id);
    assert.ok(row, 'the line is listed');
    return { chat: row.chat, at: row.at };
  };
  const DAY_1 = '2026-03-01T12:00:00.000Z';
  const DAY_2 = '2026-03-02T12:00:00.000Z';
  const DAY_3 = '2026-03-03T12:00:00.000Z';
  const DAY_5 = '2026-03-05T12:00:00.000Z';

  test('a learned line shows the day of the telling whose chat it opens, and the newest telling when no chat is kept', async () => {
    const c1 = (await createChat({})).id;
    const c2 = (await createChat({})).id;
    await tellAt(c1, DAY_1);
    await tellAt(c2, DAY_3);
    assert.deepEqual(await shown(BEES), { chat: c2, at: DAY_3 }, 'the newest telling, kept');

    await deleteChat(c2);
    assert.deepEqual(
      await shown(BEES),
      { chat: c1, at: DAY_1 },
      'a newer telling in a deleted chat'
    );

    await deleteChat(c1);
    assert.deepEqual(await shown(BEES), { chat: null, at: DAY_3 }, 'no chat kept');
  });

  test('of two tellings on one day, the line shows the time of the one whose chat it opens', async () => {
    const c1 = (await createChat({})).id;
    const c2 = (await createChat({})).id;
    await tellAt(c1, '2026-03-01T09:00:00.000Z');
    await tellAt(c2, '2026-03-01T15:00:00.000Z');
    await deleteChat(c2);

    assert.deepEqual(await shown(BEES), { chat: c1, at: '2026-03-01T09:00:00.000Z' });
  });

  test('a chat that told a line twice links it with the day of its later telling', async () => {
    const c1 = (await createChat({})).id;
    const c2 = (await createChat({})).id;
    await tellAt(c1, DAY_1);
    await tellAt(c1, DAY_2);
    await tellAt(c2, DAY_3);
    await deleteChat(c2);

    assert.deepEqual(await shown(BEES), { chat: c1, at: DAY_2 });
  });

  test('a learned line with no telling left opens no chat and shows when it was last told', async () => {
    const mem = await memory();
    const chat = (await createChat({})).id;
    await tellAt(chat, DAY_1);
    await tellAt(chat, DAY_2);
    const told = await lineOf(BEES);
    assert.ok(told);
    assert.equal(await mem.deleteEvents(told.evidence), 2);

    assert.equal((await lineOf(BEES))?.lastConfirmed, DAY_2);
    assert.deepEqual(await shown(BEES), { chat: null, at: DAY_2 });
  });

  test('What you told Uuli lists learned lines newest first by the day each shows', async () => {
    const kept = (await createChat({})).id;
    const gone = (await createChat({})).id;
    await tellAt(kept, DAY_1);
    await tellAt(kept, DAY_3, TOMATOES_LINE);
    await tellAt(gone, DAY_5);
    await deleteChat(gone);

    const order = (await toldRows())
      .map((r) => r.id)
      .filter((id) => id === BEES || id === TOMATOES);
    assert.deepEqual(order, [TOMATOES, BEES]);
    assert.deepEqual(await shown(BEES), { chat: kept, at: DAY_1 });
  });

  test("deleting a chat leaves no copy of its title anywhere, and a line's receipt names it by the day it was told there", async () => {
    const mem = await memory();
    const c1 = await createChat({ title: 'Garden notes' });
    const c2 = await createChat({ title: 'Hives with Dana Whitfield' });
    const c3 = await createChat({ title: 'Honey sales' });
    await tellBees(c1.id, 'I keep bees on the roof');
    const second = await tellBees(c2.id, 'I keep bees, two hives now');
    const third = await tellBees(c3.id, 'I keep bees and sell what they make');
    const at = async (said: typeof third) =>
      (await learnedEvents()).find((e) => e.id === said!.learned[0].event)!.at;
    const [secondAt, thirdAt] = [await at(second), await at(third)];
    assert.deepEqual((await lineOf(BEES))?.receipts, [{ source: 'chat', detail: 'Honey sales' }]);
    // The claim the second telling formed, since replaced, names its chat too.
    assert.deepEqual(await tablesHolding('Dana Whitfield'), ['chats', 'claims']);

    await deleteChat(c2.id);
    assert.deepEqual(await tablesHolding('Dana Whitfield'), []);
    assert.deepEqual((await lineOf(BEES))?.receipts, [{ source: 'chat', detail: 'Honey sales' }]);

    await deleteChat(c3.id);
    assert.deepEqual(await tablesHolding('Honey sales'), []);
    const receipt = (await lineOf(BEES))?.receipts;
    assert.match(receipt?.[0]?.detail ?? 'no line', DATED);
    assert.deepEqual(receipt, await chatFrom(thirdAt));
    assert.equal((await lineOf(BEES))?.evidence.length, 3);

    // Undo rebuilds the line from the telling left, in a chat also deleted: named by its day.
    assert.equal((await undoTurn(third)).status, 200);
    assert.deepEqual((await lineOf(BEES))?.receipts, await chatFrom(secondAt));
    assert.deepEqual(await tablesHolding('Dana Whitfield'), []);
  });

  test('a chat whose title is the words a line was learned from keeps that line after the delete, and no copy of the title', async () => {
    const mem = await memory();
    const chat = await createChat({});
    // No other test says this, so only this chat's rows can hold it.
    const text = 'I keep two hives of bees on my roof';
    lines = [{ statement: 'You keep two hives of bees on your roof', kind: 'habit', quote: text }];
    const id = (await say(chat.id, text))?.learned[0]?.id;
    assert.ok(id, 'the line is kept');
    const title = await chatTitle(chat.id);
    assert.equal(title, text);
    const [telling] = await learnedEvents();
    assert.deepEqual(await tablesHolding(title), ['chat_messages', 'chats', 'claims']);

    await deleteChat(chat.id);

    const { rows } = (await (await learnedRoute.GET()).json()) as {
      rows: { id: string; words: string }[];
    };
    const { words, ...rest } = rows.find((r) => r.id === id) ?? { words: 'no line' };
    assert.equal(words, 'You keep two hives of bees on your roof', "the line in Uuli's words");
    assert.ok(!JSON.stringify(rest).includes(title), 'the row holds no copy of the title');
    assert.deepEqual(await learnedEvents(), [telling]);
    assert.deepEqual(await tablesHolding(title), []);
    assert.deepEqual((await lineOf(id))?.receipts, await chatFrom(telling.at));
  });

  test("a chat titled with the words of a That's wrong said in it keeps the correction after the delete, and no other copy of the title", async (t) => {
    const mem = await memory();
    // A quote and an underscore, which JSON and LIKE each read as their own: the check must still
    // find a title holding them.
    const words = 'I cycle to the "Lido_East" pool, I do not drive';
    const chat = await createChat({ title: words });
    lines = [{ statement: 'You drive to the pool', kind: 'habit', quote: 'I drive to the pool' }];
    const line = (await say(chat.id, 'I drive to the pool most mornings'))?.learned[0]?.id;
    assert.ok(line, 'the line is kept');
    const telling = (await learnedEvents()).find((e) => e.body.chat === chat.id)!;
    // An answer in this chat that rested on a claim near the words, so the That's wrong also marks
    // the claim and writes the words into it, as well as keeping them as the user's own.
    const claim = 'reveal:drives-to-pool';
    const now = new Date().toISOString();
    await seedBeliefs([
      {
        id: claim,
        statement: 'You drive everywhere',
        about: [],
        kind: 'habit',
        confidence: 'medium',
        status: 'heard',
        evidence: [],
        since: now,
        lastConfirmed: now,
        receipts: [],
        by: 'uuli.reveal'
      }
    ]);
    const answer = 'answer-drives-to-pool';
    await mem.db.query(
      `insert into chat_messages (id, chat_id, role, text, cites, refs)
       values ($1, $2, 'uuli', $3, '[]'::jsonb, $4::jsonb)`,
      [answer, chat.id, 'You drive everywhere.', JSON.stringify([`claim:${claimFor(claim)}`])]
    );
    await correctAnswer(answer, words);
    const yours = toldHandle(words);
    // Remove takes the words when the test ends, pass or fail, so the tests after it list none.
    t.after(async () => void (await learned({ action: 'remove', ids: [yours] })));
    const { claimById } = await import('../src/lib/server/truth/bind.ts');
    const replaced = async () => (await claimById(claimFor(claim)!))?.status;
    assert.equal(await replaced(), 'superseded', 'the answer cited it, so their words replace it');
    assert.ok(await yoursStand(words));
    // The chat's title, and the learned line's receipt that names it. The user's own claim and
    // the log keep the words only where they are theirs.
    assert.deepEqual(await tablesHolding(words), ['chats', 'claims']);

    await deleteChat(chat.id);

    const receipt = (await lineOf(line))?.receipts;
    assert.match(receipt?.[0]?.detail ?? 'no line', DATED);
    assert.deepEqual(receipt, await chatFrom(telling.at));
    assert.equal(await replaced(), 'superseded');
    assert.ok(await yoursStand(words));
    const { rows } = (await (await learnedRoute.GET()).json()) as {
      rows: { id: string; by: string; words: string }[];
    };
    assert.deepEqual(
      rows.filter((r) => r.id === yours).map(({ id, by, words }) => ({ id, by, words })),
      [{ id: yours, by: 'you', words }]
    );
    assert.deepEqual(await tablesHolding(words), []);
  });

  test('a chat delete that fails leaves the chat and the receipt of the line it taught as they were', async () => {
    const mem = await memory();
    const chat = await createChat({ title: 'Roof notes' });
    await tellBees(chat.id, 'I keep bees on the roof');
    const before = await lineOf(BEES);
    assert.deepEqual(before?.receipts, [{ source: 'chat', detail: 'Roof notes' }]);
    // Memory refuses the chat's row, so the delete fails after the receipt is named by a day.
    await mem.db.exec(`
      create function refuse_chat_delete() returns trigger language plpgsql
        as $$ begin raise exception 'refused'; end $$;
      create trigger refuse_chat_delete before delete on chats
        for each row execute function refuse_chat_delete();`);
    try {
      await assert.rejects(deleteChat(chat.id), /refused/);
    } finally {
      await mem.db.exec(`
        drop trigger refuse_chat_delete on chats;
        drop function refuse_chat_delete();`);
    }

    assert.equal(await chatTitle(chat.id), 'Roof notes');
    assert.deepEqual(await lineOf(BEES), before);
  });

  test('a learned line the user corrected is listed as corrected, with Remove, after its chat is deleted', async () => {
    const chat = await createChat({});
    await tellBees(chat.id, 'I keep bees on the roof');
    await correctLine(BEES, 'I do not keep bees');

    await deleteChat(chat.id);

    // The learned line is gone; the user's words stand in its place, as theirs, with Remove.
    const { rows } = (await (await learnedRoute.GET()).json()) as {
      rows: { id: string; by: string; words: string; status: string; held: boolean }[];
    };
    assert.deepEqual(
      rows.map(({ by, words, status, held }) => ({ by, words, status, held })),
      [{ by: 'you', words: 'I do not keep bees', status: 'confirmed', held: false }]
    );
    assert.equal((await learned({ action: 'remove', ids: [rows[0].id] })).status, 200);
    assert.equal(await yoursStand('I do not keep bees'), false);
  });

  test('Undo on the first telling, while a repeat stands, takes its words and date from the repeat', async () => {
    const mem = await memory();
    const c1 = await createChat({ title: 'Roof' });
    const c2 = await createChat({ title: 'Hives' });
    const first = await tellBees(c1.id, 'I keep bees on the roof');
    const repeat = await tellBees(c2.id, 'I keep bees, two hives now', 'you keep bees!', 'trait');
    const repeatAt = (await learnedEvents()).find((e) => e.id === repeat!.learned[0].event)?.at;

    assert.equal((await undoTurn(first)).status, 200);

    const after = await lineOf(BEES);
    assert.equal(after?.statement, 'you keep bees!');
    assert.equal(after?.kind, 'trait');
    assert.equal(after?.since, repeatAt);
    assert.equal(after?.lastConfirmed, repeatAt);
    assert.deepEqual(after?.receipts, [{ source: 'chat', detail: 'Hives' }]);
    assert.deepEqual(after?.evidence, [repeat!.learned[0].event]);
  });

  test('Undo on a repeat that changed the wording gives back the earlier words and their vector', async () => {
    const mem = await memory();
    const c1 = await createChat({ title: 'Roof' });
    const c2 = await createChat({ title: 'Hives' });
    await tellBees(c1.id, 'I keep bees on the roof');
    const before = await lineOf(BEES);
    const repeat = await tellBees(c2.id, 'I keep bees, two hives now', 'you keep bees!', 'trait');
    assert.equal((await lineOf(BEES))?.statement, 'you keep bees!');

    assert.equal((await undoTurn(repeat)).status, 200);

    assert.deepEqual(await lineOf(BEES), before);
    const held = await standing({ sources: [LEARNED_BY] });
    const [nearest] = await nearestClaims(held, await embedOne('You keep bees'));
    assert.equal(nearest.claim.handle, BEES);
    assert.ok(nearest.score > 0.99);
  });

  test('Undo on an older repeat, then on the newer, leaves the line as its first telling said', async () => {
    const mem = await memory();
    const c1 = await createChat({ title: 'Roof' });
    const c2 = await createChat({ title: 'Hives' });
    const c3 = await createChat({ title: 'Honey' });
    await tellBees(c1.id, 'I keep bees on the roof');
    const before = await lineOf(BEES);
    const older = await tellBees(c2.id, 'I keep bees, two hives now', 'You keep bees', 'trait');
    const newer = await tellBees(c3.id, 'I keep bees and sell the honey', 'You keep bees', 'fact');

    assert.equal((await undoTurn(older)).status, 200);
    assert.deepEqual((await lineOf(BEES))?.receipts, [{ source: 'chat', detail: 'Honey' }]);
    assert.equal((await undoTurn(newer)).status, 200);

    assert.deepEqual(await lineOf(BEES), before);
  });

  test('turning learning off keeps or removes what was learned, as asked', async () => {
    const chat = await createChat({});
    lines = [
      { statement: "You're vegetarian", kind: 'fact', quote: "I'm vegetarian" },
      { statement: 'You play the cello', kind: 'habit', quote: 'I play the cello on Sundays' }
    ];
    const said = await say(chat.id, "I'm vegetarian and I play the cello on Sundays");
    assert.equal(said?.learned.length, 2);

    assert.equal((await learned({ action: 'switch', on: false, removeAll: false })).status, 200);
    assert.equal((await learnedBeliefs()).length, 2);
    assert.equal((await learnedEvents()).length, 2);

    assert.equal((await learned({ action: 'switch', on: true })).status, 200);
    assert.equal((await learned({ action: 'switch', on: false, removeAll: true })).status, 200);
    assert.deepEqual(await learnedBeliefs(), []);
    assert.deepEqual(await learnedEvents(), []);
  });

  test("the list holds the user's corrections and learned lines with their words, and That's me confirms", async () => {
    const mem = await memory();
    const chat = await createChat({});
    const said = await say(chat.id, 'How do I spend my mornings?');
    await correctAnswer(said!.reply.id, 'I swim, I do not cycle');
    lines = [{ statement: 'You swim before work', kind: 'habit', quote: 'I swim before work' }];
    const taught = await say(chat.id, 'I swim before work most days');
    const learnedId = taught!.learned[0].id;
    const youId = toldHandle('I swim, I do not cycle');

    const listed = (await (await learnedRoute.GET()).json()) as {
      on: boolean;
      rows: { id: string; by: string; words: string }[];
    };

    assert.equal(listed.on, true);
    assert.deepEqual(
      listed.rows.map(({ id, by, words }) => ({ id, by, words })),
      [
        { id: learnedId, by: 'chat', words: 'You swim before work' },
        { id: youId, by: 'you', words: 'I swim, I do not cycle' }
      ]
    );
    assert.equal((await learned({ action: 'confirm', id: learnedId })).status, 200);
    assert.equal((await lineOf(learnedId))?.status, 'confirmed');
    const yours = (await lineOf(youId))?.status;
    assert.equal((await learned({ action: 'confirm', id: youId })).status, 400);
    assert.equal((await lineOf(youId))?.status, yours);
  });

  test("Remove on the words of a That's wrong takes them from every row, and the claim stays corrected", async () => {
    const mem = await memory();
    const words = 'I gave up coffee in the spring';
    const claim = 'reveal:coffee-mornings';
    const now = new Date().toISOString();
    await seedBeliefs([
      {
        id: claim,
        statement: 'You drink coffee every morning',
        about: [],
        kind: 'habit',
        confidence: 'medium',
        status: 'heard',
        evidence: [],
        since: now,
        lastConfirmed: now,
        receipts: [],
        by: 'uuli.reveal'
      }
    ]);
    const chat = await createChat({});
    const answer = 'answer-coffee';
    await mem.db.query(
      `insert into chat_messages (id, chat_id, role, text, cites, refs)
       values ($1, $2, 'uuli', $3, '[]'::jsonb, $4::jsonb)`,
      [
        answer,
        chat.id,
        'You drink coffee every morning.',
        JSON.stringify([`claim:${claimFor(claim)}`])
      ]
    );
    const holding = async () => {
      const r = await mem.db.query<{ n: number }>(
        `select ((select count(*) from claims where text like $1 or words like $1)
               + (select count(*) from events where body::text like $1))::int as n`,
        [`%${words}%`]
      );
      return r.rows[0].n;
    };

    await correctAnswer(answer, words);
    // A That's wrong keeps the words on the user's claim and in its event.
    const { claimById } = await import('../src/lib/server/truth/bind.ts');
    assert.equal((await claimById(claimFor(claim)!))?.status, 'superseded');
    assert.equal(await holding(), 2);

    const res = await learned({ action: 'remove', ids: [toldHandle(words)] });

    assert.equal(res.status, 200);
    assert.equal(await holding(), 0, 'the words are nowhere');
    assert.equal(await yoursStand(words), false);
    // What they replaced stays replaced: Remove takes their words, not their correction.
    assert.equal((await claimById(claimFor(claim)!))?.status, 'superseded');
  });

  // Taking back That's me, and whether a chat taught something Uuli still holds. Each new route is
  // loaded where it is used, so the rest of this file still runs on a commit without it.
  const taught = async (chat: string) => {
    const route = await import('../src/routes/api/chats/[id]/taught/+server.ts');
    const res = await route.GET({ params: { id: chat } } as Parameters<typeof route.GET>[0]);
    return ((await res.json()) as { taught: unknown }).taught;
  };

  test("That's me can be taken back, to what the line was before", async () => {
    const mem = await memory();
    const chat = await createChat({});
    lines = [{ statement: 'You keep bees', kind: 'habit', quote: 'I keep bees' }];
    const id = (await say(chat.id, 'I keep bees on the roof'))!.learned[0].id;

    const confirmed = await learned({ action: 'confirm', id });
    assert.deepEqual(await confirmed.json(), { ok: true, was: 'heard' });
    const undone = await learned({ action: 'unconfirm', id, was: 'heard' });

    assert.equal(undone.status, 200);
    assert.equal((await lineOf(id))?.status, 'heard');
  });

  test("a line the user replaced offers no That's me, and stays corrected", async () => {
    const chat = await createChat({});
    lines = [{ statement: 'You keep bees', kind: 'habit', quote: 'I keep bees' }];
    const id = (await say(chat.id, 'I keep bees on the roof'))!.learned[0].id;
    await correctLine(id, 'I keep wasps, not bees');

    assert.equal((await learned({ action: 'confirm', id })).status, 404);
    assert.equal((await learned({ action: 'unconfirm', id, was: 'corrected' })).status, 404);

    assert.equal((await lineOf(id))?.status, 'corrected');
  });

  test("taking back That's me refuses what it cannot do, and changes nothing", async () => {
    const mem = await memory();
    const chat = await createChat({});
    const asked = await say(chat.id, 'How do I spend my mornings?');
    await correctAnswer(asked!.reply.id, 'I swim, I do not cycle');
    const yours = toldHandle('I swim, I do not cycle');
    lines = [{ statement: 'You keep bees', kind: 'habit', quote: 'I keep bees' }];
    const id = (await say(chat.id, 'I keep bees on the roof'))!.learned[0].id;
    const error = async (res: Response) => ((await res.json()) as { error: string }).error;

    // Not marked That's me: nothing to take back.
    assert.equal((await learned({ action: 'unconfirm', id, was: 'heard' })).status, 409);
    assert.equal((await lineOf(id))?.status, 'heard');

    await learned({ action: 'confirm', id });
    const notAStatus = await learned({ action: 'unconfirm', id, was: 'confirmed' });
    assert.equal(notAStatus.status, 400);
    assert.equal(await error(notAStatus), 'Taking back needs what the line was.');
    assert.equal((await lineOf(id))?.status, 'confirmed');
    // A name every object has, and a word that is no status at all, are refused the same way.
    for (const was of ['toString', 'banana']) {
      const refused = await learned({ action: 'unconfirm', id, was });
      assert.equal(refused.status, 400, `was ${was}`);
      assert.equal((await lineOf(id))?.status, 'confirmed', `was ${was}`);
    }

    const own = await learned({ action: 'unconfirm', id: yours, was: 'heard' });
    assert.equal(own.status, 400);
    assert.equal(await error(own), 'Only a line Uuli learned from a chat can be confirmed.');

    assert.equal((await learned({ action: 'unconfirm', id: 'b:none', was: 'heard' })).status, 404);
  });

  test('a chat says whether it taught a line Uuli still holds', async () => {
    const c1 = await createChat({});
    const c2 = await createChat({});
    const quiet = await createChat({});
    await say(quiet.id, 'What is on today?');
    const first = await tellBees(c1.id, 'I keep bees on the roof');
    assert.equal(await taught(c1.id), true);
    assert.equal(await taught(quiet.id), false);

    await tellBees(c2.id, 'I keep bees, two hives');
    assert.equal(await taught(c1.id), true);
    assert.equal(await taught(c2.id), true);

    await learned({ action: 'remove', ids: [first!.learned[0].id] });
    assert.equal(await taught(c1.id), false);
    assert.equal(await taught(c2.id), false);
  });

  test('a chat whose only line was undone taught nothing Uuli still holds', async () => {
    const chat = await createChat({});
    await undoTurn(await tellBees(chat.id, 'I keep bees on the roof'));
    assert.equal(await taught(chat.id), false);
  });

  test('a chat whose only line the user corrected still taught a line Uuli holds', async () => {
    const chat = await createChat({});
    await tellBees(chat.id, 'I keep bees on the roof');
    await correctLine(BEES, 'I do not keep bees');
    assert.equal(await taught(chat.id), true);
  });

  test("a chat whose only lesson is a That's wrong taught something Uuli holds, until it is removed", async () => {
    const chat = await createChat({});
    const asked = await say(chat.id, 'How do I spend my mornings?');
    assert.equal(await taught(chat.id), false);
    await correctAnswer(asked!.reply.id, 'I swim, I do not cycle');
    assert.equal(await taught(chat.id), true);

    await learned({ action: 'remove', ids: [toldHandle('I swim, I do not cycle')] });
    assert.equal(await taught(chat.id), false);
  });

  test("the same That's wrong said in two chats is something each chat taught, until it is removed", async () => {
    const c1 = await createChat({});
    const c2 = await createChat({});
    const words = 'I swim, I do not cycle';
    await correctAnswer((await say(c1.id, 'How do I spend my mornings?'))!.reply.id, words);
    await correctAnswer((await say(c2.id, 'What do I do before work?'))!.reply.id, words);
    assert.equal(await taught(c1.id), true);
    assert.equal(await taught(c2.id), true);

    await learned({ action: 'remove', ids: [toldHandle(words)] });
    assert.equal(await taught(c1.id), false);
    assert.equal(await taught(c2.id), false);
  });

  test('a chat whose only line is retired, so What you told Uuli does not list it, taught nothing the delete names', async () => {
    const chat = await createChat({});
    await tellBees(chat.id, 'I keep bees on the roof');
    // Its writer stops forming it: the line's claim is retired.
    const { retireHandles } = await import('../src/lib/server/truth/formed.ts');
    await retireHandles([BEES]);
    const { rows } = (await (await learnedRoute.GET()).json()) as { rows: { id: string }[] };
    assert.deepEqual(
      rows.filter((r) => r.id === BEES),
      []
    );
    assert.equal(await taught(chat.id), false);
  });

  test('a chat whose line a later never-say rule holds still taught a line Uuli holds', async () => {
    const chat = await createChat({});
    await tellBees(chat.id, 'I keep bees on the roof');
    await saveRule('g-bees', 'never_say', 'bees');
    assert.equal(await taught(chat.id), true);
  });

  test('whether a chat taught something answers right with 20 lines and 20 corrections held, for a chat that taught nothing and chats that taught lines', async () => {
    const { quiet, taughtLines, corrected } = await seedTaught((next) => (lines = next));
    assert.equal(await taught(quiet), false);
    for (const chat of [...taughtLines, ...corrected]) assert.equal(await taught(chat), true, chat);
  });
});

describe('what learned lines send, and in whose words', () => {
  before(emptyMemory);

  // A stand-in for the embedding model. A test pins a text's vector in `pinned`; any other text
  // gets its own direction, past the first thirty, which the tests keep for vectors they build.
  /** A unit vector whose cosine with `axis(i)` is `cos`, the rest of it along `axis(j)`. */
  const toward = (i: number, j: number, cos: number) =>
    axis(i).map((x, k) => x * cos + (k === j ? Math.sqrt(1 - cos * cos) : 0));
  const pinned = new Map<string, number[]>();
  let nextAxis = 30;
  const fakeEmbedder = async (texts: string[]) =>
    texts.map((t) => {
      if (!pinned.has(t)) pinned.set(t, axis(nextAxis++));
      return pinned.get(t)!;
    });

  /**
   * A line a chat heard and the user never confirmed, as recall sends it in the AI's restatement,
   * or as the connected AI hears it in any words: marked as Uuli's guess.
   */
  const heard = (words: string) => `They told Uuli: ${words} ${GUESS_MARK}`;
  before(async () => (await import('@uuli/models')).useEmbedder(fakeEmbedder));

  // Friday 20 November 2026, 3 pm, local time.
  const NOW = new Date(2026, 10, 20, 15, 0);

  /** Teaches one telling as a chat would, its statement's and quote's vector pinned; returns its id. */
  async function teach(statement: string, quote: string, chat: string, vector: number[]) {
    pinned.set(statement, vector);
    pinned.set(quote, vector);
    const [line] = await seedLines([{ statement, kind: 'habit', quote }], {
      chat,
      message: `${chat}:m`,
      text: quote
    });
    assert.ok(line, `"${statement}" is learned`);
    return line.id;
  }

  /** Deletes every line of what the user told Uuli. */
  async function clearTold() {
    const mem = await memory();
    await mem.db.query(`delete from claims where source in ('you', $1)`, [LEARNED_BY]);
  }

  const chatRecall = async (question: string) =>
    recall(
      { question, purpose: 'chat', budget: RECALL_BUDGET.chat },
      { gate: await openGate('chat'), now: NOW }
    );
  const chatEvidence = async (question: string) =>
    (await chatRecall(question)).evidence.map((e) => e.text);

  /** who_am_i answers only once Uuli has met the user. */
  async function met() {
    const mem = await memory();
    if (await mem.latestReveal()) return;
    await mem.saveReveal('r1', 'run1', {
      headline: 'Someone who keeps a small garden.',
      name: 'Robin',
      observations: [],
      questions: [],
      withheld: [],
      createdAt: '2026-11-01T00:00:00.000Z'
    } as unknown as Reveal);
  }

  test("a heard learned line reaches a chat in Uuli's words, marked as its guess, and its quote stays on the Mac", async () => {
    await clearTold();
    const question = 'Where do I keep bees?';
    pinned.set(question, axis(1));
    const statement = 'You keep bees on the roof';
    const quote = 'I keep bees up on my roof';
    await teach(statement, quote, 'c:bees', axis(1));

    const lines = await chatEvidence(question);
    assert.ok(lines.includes(heard(statement)), "Uuli's line, marked as its guess");
    assert.ok(!lines.some((t) => t.includes(quote)), 'no code decides the quote says no more');
  });

  test("a heard learned line reaches a connected AI through who_am_i, search_thoughts and how_i_work as Uuli's guess, until That's me", async () => {
    await clearTold();
    await met();
    const query = 'What do I do on the river?';
    pinned.set(query, axis(2));
    const statement = 'You kayak on the river';
    const quote = 'I kayak on the river';
    const id = await teach(statement, quote, 'c:kayak', axis(2));

    assert.ok((await chatEvidence(query)).includes(heard(statement)), 'a chat sends it as a guess');
    for (const said of [await mcp('who_am_i'), await mcp('search_thoughts', { query })]) {
      assert.ok(said.includes(heard(statement)), "Uuli's guess");
      assert.ok(!said.includes(quote), 'never the quote');
    }
    // how_i_work says each line with where it came from, not as "They told Uuli".
    assert.ok(
      (await mcp('how_i_work')).includes(`${statement} ${GUESS_MARK}`),
      'how_i_work marks it'
    );
    // Once they mark it "That's me" it is theirs, so the mark goes.
    await confirmLearned(id);
    for (const said of [await mcp('who_am_i'), await mcp('search_thoughts', { query })]) {
      assert.ok(said.includes(`They told Uuli: ${statement}`), 'the line they confirmed');
      assert.ok(!said.includes(heard(statement)), 'no longer a guess');
    }
  });

  test('a confirmed learned line reaches who_am_i, search_thoughts and how_i_work as the line they confirmed', async () => {
    await clearTold();
    await met();
    const query = 'What do I grow?';
    pinned.set(query, axis(3));
    const statement = 'You grow chillies on the balcony';
    const quote = 'I grow chillies on my balcony';
    const id = await teach(statement, quote, 'c:chilli', axis(3));
    assert.deepEqual(await confirmLearned(id), { status: 'confirmed', was: 'heard' });

    for (const said of [await mcp('who_am_i'), await mcp('search_thoughts', { query })]) {
      assert.ok(said.includes(statement), 'the line they confirmed');
      assert.ok(!said.includes(quote), 'never the quote');
    }
    const told = (JSON.parse(await mcp('how_i_work')) as { told: { statement: string }[] }).told;
    assert.deepEqual(
      told.map((t) => t.statement),
      [statement]
    );
  });

  test('a line told in several chats is judged by its newest telling, which says more, so the line goes as What you told Uuli shows it', async () => {
    await clearTold();
    const question = 'When do I swim?';
    pinned.set(question, axis(4));
    const statement = 'You swim in the lake before work';
    const older = 'I swim in the lake before I work';
    // Mornings and a start are not in the line, so these words say more than it does.
    const newer = 'my mornings start with a swim in the lake';
    const id = await teach(statement, older, 'c:swim-1', axis(4));
    await teach(statement, newer, 'c:swim-2', axis(4));

    const lines = await chatEvidence(question);
    assert.ok(lines.includes(heard(statement)), 'the line, for the newest telling');
    assert.ok(!lines.some((t) => t.includes(newer)), 'not the words that say more');
    assert.ok(!lines.some((t) => t.includes(older)), 'no other text');
    const row = (await learnedList()).find((r) => r.id === id);
    assert.equal(
      row?.words,
      statement,
      'the same words What you told Uuli shows beside "That\'s me"'
    );
  });

  test('undoing the newest telling keeps the line on the telling left, with no word of the undone turn', async () => {
    await clearTold();
    const question = 'Where do I run?';
    pinned.set(question, axis(5));
    const statement = 'You run along the canal';
    const older = 'I run along the canal';
    const newer = 'my run is along the canal';
    await teach(statement, older, 'c:run-1', axis(5));
    await teach(statement, newer, 'c:run-2', axis(5));

    const told = await (await memory()).events({ sources: ['you'], kinds: ['learned'] });
    assert.equal(
      await undoLearned(told.filter((e) => e.body.chat === 'c:run-2').map((e) => e.id)),
      'undone'
    );
    const lines = await chatEvidence(question);
    assert.ok(lines.includes(heard(statement)), 'the line, on the telling left');
    assert.ok(!lines.some((t) => t.includes(newer)), 'no word of the undone turn');
    assert.ok(!lines.some((t) => t.includes(older)), 'no quote either');
  });

  test('a confirmed line whose chat was deleted still reaches how_i_work, said in a chat on its date', async () => {
    await clearTold();
    const statement = 'You bake sourdough on Sundays';
    const quote = 'I bake sourdough on Sundays';
    const id = await teach(statement, quote, 'c:bread', axis(7));
    await confirmLearned(id);

    await deleteChat('c:bread');

    const told = (
      JSON.parse(await mcp('how_i_work')) as { told: { statement: string; said: string }[] }
    ).told;
    const line = told.find((t) => t.statement === statement);
    assert.ok(line, 'the line still reaches how_i_work');
    assert.match(line.said, /^said in a chat on \d{4}-\d{2}-\d{2}$/);
  });

  test('a learned line the user said is wrong goes in the words of their correction', async () => {
    await clearTold();
    const mem = await memory();
    const question = 'Which choir am I in?';
    pinned.set(question, axis(6));
    const statement = 'You sing tenor in the town choir';
    const quote = 'I sing tenor in the town choir';
    const id = await teach(statement, quote, 'c:choir', axis(6));
    await mem.db.query(`insert into chats (id, title) values ('c:wrong', 'A chat')`);
    // The answer cited the learned line: its claim, by id, is what That's wrong replaces.
    const learnedClaim = await claimByHandle(id);
    await mem.db.query(
      `insert into chat_messages (id, chat_id, role, text, cites, refs)
       values ('c:wrong:a', 'c:wrong', 'uuli', 'An answer.', $1::jsonb, $2::jsonb)`,
      [JSON.stringify([id]), JSON.stringify([`claim:${learnedClaim?.id}`])]
    );
    const words = 'I moved to the bass section in spring';
    pinned.set(words, axis(6));
    await correctAnswer('c:wrong:a', words);

    const lines = await chatEvidence(question);
    // The line they said is wrong never reaches the prompt; their words stand in its place.
    assert.ok(!lines.some((t) => t.includes(statement)), 'not the line they said is wrong');
    // A told line says when it was said: today, with the time.
    assert.ok(
      lines.some((t) => toldToday(t, words)),
      lines.join('\n')
    );
    assert.ok(!lines.some((t) => t.includes(quote)), 'not the words they took back');
  });

  test("a full told budget still sends the correction first, then learned lines nearest first, as Uuli's guesses", async () => {
    await clearTold();
    const mem = await memory();
    const question = 'What do I do at the allotment?';
    pinned.set(question, axis(11));
    const statement = 'You keep chickens at the allotment';
    const id = await teach(statement, 'I keep chickens at the allotment', 'c:hens', axis(12));
    await mem.db.query(`insert into chats (id, title) values ('c:hens-wrong', 'A chat')`);
    const learnedClaim = await claimByHandle(id);
    await mem.db.query(
      `insert into chat_messages (id, chat_id, role, text, cites, refs)
       values ('c:hens-wrong:a', 'c:hens-wrong', 'uuli', 'An answer.', $1::jsonb, $2::jsonb)`,
      [JSON.stringify([id]), JSON.stringify([`claim:${learnedClaim?.id}`])]
    );
    const words = 'I gave the hens to a neighbour last year';
    pinned.set(words, axis(12));
    await correctAnswer('c:hens-wrong:a', words);
    // Sixty lines of about 70 characters, each a little farther from the question than the one
    // before: more than the told budget leaves after the correction.
    const learned: string[] = [];
    for (let k = 0; k < 60; k++) {
      const quote = `I grow row ${k} of runner beans at my allotment plot`;
      const line = `You grow bean row ${k} of runners at your allotment plot`;
      await teach(line, quote, `c:beans-${k}`, toward(11, 13, 0.95 - 0.015 * k));
      learned.push(heard(line));
    }

    const lines = await chatEvidence(question);
    const correction = lines.findIndex((t) => toldToday(t, words));
    assert.ok(correction >= 0, 'the correction is sent');
    const sent = lines.filter((t) => learned.includes(t));
    assert.ok(sent.length > 0 && sent.length < learned.length, 'learned lines fill the rest');
    assert.deepEqual(sent, learned.slice(0, sent.length), 'nearest first');
    assert.ok(
      sent.every((t) => lines.indexOf(t) > correction),
      'after the correction'
    );
    assert.ok(!lines.some((t) => t.includes('I grow row')), 'never a quote');
  });

  test("a fact the user told Uuli once is still in the chat's told lines a year later", async () => {
    await clearTold();
    const question = 'What do I eat?';
    pinned.set(question, axis(14));
    await teach("You're vegetarian", "I'm vegetarian", 'c:veg', axis(14));
    const aYearOn = new Date(NOW.getFullYear() + 1, NOW.getMonth(), NOW.getDate(), 15, 0);
    const { evidence } = await recall(
      { question, purpose: 'chat', budget: RECALL_BUDGET.chat },
      { gate: await openGate('chat'), now: aYearOn }
    );
    assert.ok(evidence.some((e) => e.text === heard("You're vegetarian")));
  });
});

// Last in the file: its module mock of the toast stays in place for the rest of the run.
test('"This matters more" with no lesson back says the item moved up only when the core says it moved', async () => {
  const toasted: string[] = [];
  mock.module('#lib/ui/toast.svelte.ts', {
    namedExports: { toast: (text: string) => void toasted.push(text) }
  });
  const { mattersMore } = await import('../src/lib/lessons/learned.ts');
  const realFetch = globalThis.fetch;
  try {
    for (const moved of [true, false]) {
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ ok: true, moved }), { status: 200 })) as typeof fetch;
      await mattersMore('k1', () => {});
    }
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.deepEqual(toasted, ['Noted. Uuli moved it up.', 'Noted.']);
});
