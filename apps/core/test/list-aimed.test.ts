// Asked of you: a group line becomes an ask only when it is aimed at the user. With the user's AI
// sorting, its `for` says who a line is for; with no AI, only facts do: the user's own line, a one
// to one, an inline reply to the user by id, or the user's name exactly as stored
// (docs/decisions/2026-12-09_the-list-reads-no-words-without-your-ai.md). Every line and person
// here is made up.
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, mock, test } from 'node:test';
import type { Reveal, UuliEvent } from '@uuli/contract';
import type { Msg } from '@uuli/funnel';
import { NOW, PRIYA } from './forty-lines.ts';
import { emptyMemory, useThrowawayHome } from './home.ts';
import type { Due } from '@uuli/contract';
import type { KeeperView } from '#lib/keepers/types.ts';
import { act, isWaiting, planLine, WAVE_OFF, waveOffControls } from '../src/lib/keepers/types.ts';

useThrowawayHome('list-aimed', { tmp: true });
process.env.UULI_SCAN_HOME = process.env.HOME;

/** What the stand-in sorter calls every line it is given, and who it says it is for. */
let sorterSays: 'ask' | 'plan' = 'ask';
let sorterFor: 'you' | 'someone_else' | 'everyone' | undefined = 'you';
mock.module('#lib/server/watch/sort.ts', {
  exports: {
    sortWithAgent: async (_agent: unknown, inputs: { msg: Msg }[]) =>
      new Map(
        inputs.map((x) => [
          x.msg,
          { keep: true, kind: sorterSays, ...(sorterFor ? { for: sorterFor } : {}) }
        ])
      )
  }
});

const { memory } = await import('@uuli/memory');
const { useAskReader } = await import('@uuli/models');
const { aimOf } = await import('#lib/server/watch/extract.ts');
const { commitments } = await import('#lib/server/processors/commitments.ts');
const { forgetOwnerNames, ownerNames } = await import('#lib/server/owner.ts');
const { moments } = await import('#lib/server/processors/moments.ts');
const { runProcessors } = await import('#lib/server/processors/run.ts');
const { answer, keep } = await import('#lib/server/watch/keepers.ts');
const { itemSaves, saveItem } = await import('#lib/keepers/nudge.ts');
const { GET, POST } = await import('../src/routes/api/keepers/+server.ts');
const { POST: UNDO } = await import('../src/routes/api/undo/+server.ts');

const mem = await memory();
const db = mem.db;
const priya = { names: [PRIYA], replyToMine: false };

beforeEach(async () => {
  // The names are read once per process; each test saves its own reveal.
  forgetOwnerNames();
  await db.query(`delete from events`);
  await db.query(`delete from moments`);
  await db.query(`delete from keepers`);
  await db.query(`delete from reveals`);
  await mem.setSetting('processors', {});
  await mem.setSetting('watch', { on: true, pausedUntil: null, aiSort: false, cursors: {} });
});

const line = (over: Partial<Msg>): Msg => ({
  id: 'whatsapp:1',
  app: 'WhatsApp',
  at: new Date(2026, 10, 24, 10, 5).toISOString(),
  fromMe: false,
  conversation: 'wa:flat',
  conversationName: 'Flat',
  group: true,
  sender: 'Tom',
  text: 'Can you take the bins out tonight?',
  ...over
});

async function saveRevealNamed(name: string) {
  await mem.saveReveal('r1', 'run1', {
    headline: 'Someone who plans the week on Sunday night.',
    name,
    observations: [],
    questions: [],
    withheld: []
  } as unknown as Reveal);
}

test('with no AI, a group line is aimed by facts: the name as stored, a reply by id', () => {
  assert.equal(aimOf(line({ text: '@Priya can you check the meter?' }), priya), 'named');
  assert.equal(aimOf(line({ text: 'Priya, can you check the meter?' }), priya), 'named');
  // Only the name in the same letters: no reading of case or of words around it.
  assert.equal(aimOf(line({ text: 'priya can you check the meter?' }), priya), 'none');
  assert.equal(aimOf(line({ text: 'Priyanka can you check the meter?' }), priya), 'none');
  assert.equal(aimOf(line({}), { ...priya, replyToMine: true }), 'reply');
  assert.equal(aimOf(line({}), priya), 'none');
  // No group word is read: "everyone" is someone else's line too.
  assert.equal(aimOf(line({ text: 'Everyone please fill in the sheet' }), priya), 'none');
  assert.equal(aimOf(line({ group: false }), priya), 'direct');
  assert.equal(aimOf(line({ fromMe: true, sender: undefined }), priya), 'direct');
});

test('with no AI, a mail asks something of the user only on their To line, from someone they deal with', () => {
  const mail = (over: Partial<Msg>) =>
    line({ app: 'Mail', group: false, conversation: 'mail:ben', sender: 'Ben', ...over });
  assert.equal(aimOf(mail({ addressed: 'to' }), { ...priya, dealtWith: true }), 'direct');
  assert.equal(aimOf(mail({ addressed: 'cc' }), { ...priya, dealtWith: true }), 'none');
  assert.equal(aimOf(mail({ addressed: 'to' }), { ...priya, dealtWith: false }), 'none');
});

test("the user's names under a test are the reveal's first name alone, never its surname", async () => {
  await saveRevealNamed('Priya Raman');
  assert.deepEqual(await ownerNames(), ['Priya']);
});

describe('with no AI, the reader on this Mac', () => {
  /** The reader says every line asks something. */
  before(() =>
    useAskReader(async () => ({
      scores: { ask: 0.99, promise: 0, moved: 0, called_off: 0 },
      kinds: ['ask']
    }))
  );
  after(() => useAskReader(null));

  const alert = (row: string, conversation: string, group: boolean, text: string): UuliEvent => ({
    id: `messages:alert:${row}`,
    at: new Date(NOW.getTime() - 60_000).toISOString(),
    seen: NOW.toISOString(),
    source: 'messages',
    kind: 'alert',
    handles: [conversation],
    body: {
      app: conversation.split(':')[0],
      conversation,
      sender: 'Sam',
      fromMe: false,
      group,
      text
    }
  });

  test('keeps an ask from a one to one, and a group line only when it names the user', async () => {
    await saveRevealNamed('Priya Raman');
    await mem.appendEvents([
      alert('1', 'Teams:Sam', false, 'Can you send the launch checklist?'),
      alert('2', 'Slack:#eng', true, 'Dana could you rerun the migration?'),
      alert('3', 'Slack:#ops', true, 'Priya can you rerun the backup?')
    ]);
    await runProcessors([moments, commitments], { now: NOW });
    const kept = await db.query<{ kind: string; aim: string | null; conversation: string }>(
      `select kind, aim, conversation from keepers order by conversation`
    );
    assert.deepEqual(kept.rows, [
      { kind: 'ask', aim: 'named', conversation: 'Slack:#ops' },
      { kind: 'ask', aim: 'direct', conversation: 'Teams:Sam' }
    ]);
  });
});

describe("with the user's AI sorting", () => {
  // With the user's AI sorting, every line goes to it and its `for` says who the line is for: an
  // ask for someone else makes no item. The sorter is a stand-in here: no AI is called.
  before(emptyMemory);

  beforeEach(async () => {
    // The names are read once per process; each test starts from this reveal's.
    forgetOwnerNames();
    await db.query(`delete from events`);
    await db.query(`delete from moments`);
    await db.query(`delete from keepers`);
    await db.query(`delete from reveals`);
    await mem.setSetting('processors', {});
    await mem.setSetting('access', { sources: {}, folders: [], agent: { cli: 'claude' } });
    await mem.setSetting('watch', { on: true, pausedUntil: null, aiSort: true, cursors: {} });
    await saveRevealNamed('Priya Raman');
  });

  /** A WhatsApp line, `minutesAgo` before now. Without `group: false`, it is in the Flat group. */
  const said = (
    n: number,
    minutesAgo: number,
    text: string,
    over: { fromMe?: boolean; sender?: string; replyTo?: string; group?: boolean } = {}
  ): UuliEvent => {
    const group = over.group ?? true;
    const conversation = group ? 'wa:flat' : 'wa:sam';
    return {
      id: `messages:whatsapp:${n}`,
      at: new Date(NOW.getTime() - minutesAgo * 60_000).toISOString(),
      seen: NOW.toISOString(),
      source: 'messages',
      kind: 'message',
      handles: [conversation],
      body: {
        app: 'WhatsApp',
        conversation,
        conversationName: group ? 'Flat' : 'Sam',
        sender: over.fromMe ? null : (over.sender ?? 'Sam'),
        fromMe: over.fromMe ?? false,
        group,
        text,
        ...(over.replyTo ? { replyTo: over.replyTo } : {})
      }
    };
  };

  /** Runs the watcher's processors over the lines; what the list kept, by id. */
  async function keptFrom(events: UuliEvent[]) {
    await mem.appendEvents(events);
    await runProcessors([moments, commitments], { now: NOW });
    return (
      await db.query<{ kind: string; aim: string | null }>(
        `select kind, aim from keepers order by id`
      )
    ).rows;
  }

  test('an ask the sorter says is for the user is kept, aimed at them', async () => {
    sorterSays = 'ask';
    sorterFor = 'you';
    const got = await keptFrom([said(1, 1, 'Send me the deck before the meeting on Friday')]);
    assert.deepEqual(got, [{ kind: 'ask', aim: 'direct' }]);
  });

  test('an ask the sorter says is for someone else makes no item, whatever its words', async () => {
    sorterSays = 'ask';
    sorterFor = 'someone_else';
    const got = await keptFrom([said(1, 1, 'Priya send me the deck before the meeting on Friday')]);
    assert.deepEqual(got, []);
  });

  test('an ask to everyone is kept as an ask, aimed at everyone', async () => {
    sorterSays = 'ask';
    sorterFor = 'everyone';
    const got = await keptFrom([said(1, 1, 'Please fill in the sheet by Friday')]);
    assert.deepEqual(got, [{ kind: 'ask', aim: 'everyone' }]);
  });

  test('a plan for someone else is still kept: only an ask or a problem report is gated', async () => {
    sorterSays = 'plan';
    sorterFor = 'someone_else';
    const got = await keptFrom([said(1, 1, 'Deck review before the meeting on Friday')]);
    assert.deepEqual(got, [{ kind: 'plan', aim: 'none' }]);
  });

  test("the user's own line is aimed at them whatever the sorter says it is for", async () => {
    sorterSays = 'plan';
    sorterFor = 'someone_else';
    const got = await keptFrom([said(1, 1, 'Dinner at mine on Friday', { fromMe: true })]);
    assert.deepEqual(got, [{ kind: 'plan', aim: 'direct' }]);
  });
});

describe('why the user waved an item off, and the days the list saves', () => {
  // Why the user waved an item off: each choice on the card stores its reason and says so in the
  // item's history, Clear stores "cleared", Undo forgets the reason, and a kept ask records who it
  // was aimed at and its group's name. And each date the list saves (New date, No date, I'll do it
  // with a date, It moved) lands on an item due on a day with no time, and Undo puts that day back.
  // Every item and person here is made up.
  before(emptyMemory);

  beforeEach(async () => {
    await db.query(`delete from keepers`);
    // The list reads the truth layer: a press in an earlier test is a claim that still stands.
    await db.query(`delete from claim_links`);
    await db.query(`delete from claims`);
    await db.query(
      `insert into keepers (id, kind, title, who, found) values
       ('k-rota', 'ask', 'Send the pear rota', 'Ada', now()),
       ('k-kite', 'ask', 'Mend the kite', 'Ivo', now() - interval '9 days')`
    );
  });

  const row = async (id: string) =>
    (
      await db.query<{
        status: string;
        reason: string | null;
        history: { change: string }[];
      }>(`select status, reason, history from keepers where id = $1`, [id])
    ).rows[0];

  /** The ids Waiting on you shows, read through the keepers route as the list reads them. */
  const waiting = async () => {
    const res = await GET({ url: new URL('http://127.0.0.1/api/keepers') } as Parameters<
      typeof GET
    >[0]);
    const { keepers } = (await res.json()) as { keepers: KeeperView[] };
    return keepers.filter(isWaiting).map((k) => k.id);
  };

  const post = (body: Record<string, unknown>) =>
    POST({
      request: new Request('http://127.0.0.1/api/keepers', {
        method: 'POST',
        body: JSON.stringify(body)
      })
    } as Parameters<typeof POST>[0]);

  test('each wave-off stores its reason and says so in the history', async () => {
    await answer(db, 'k-rota', 'dismiss', undefined, 'no-action');
    const k = await row('k-rota');
    assert.equal(k.status, 'dismissed');
    assert.equal(k.reason, 'no-action');
    assert.match(k.history.at(-1)!.change, /No action needed$/);

    // Dismiss with no reason (a row's Dismiss, a promise's Remove) keeps none and adds no line.
    await answer(db, 'k-kite', 'dismiss');
    const kite = await row('k-kite');
    assert.equal(kite.status, 'dismissed');
    assert.equal(kite.reason, null);
    assert.deepEqual(kite.history, []);
  });

  test('Undo clears the reason, and Clear these stores cleared', async () => {
    await answer(db, 'k-rota', 'dismiss', undefined, 'not-mine');
    await answer(db, 'k-rota', 'reopen');
    assert.deepEqual(
      { status: (await row('k-rota')).status, reason: (await row('k-rota')).reason },
      { status: 'open', reason: null }
    );

    await answer(db, 'k-kite', 'clear-older');
    assert.equal((await row('k-kite')).reason, 'cleared');
  });

  test('each wave-off on the keepers route takes the ask out of Waiting on you with its reason, and any other reason is refused', async () => {
    assert.equal(WAVE_OFF.length, 3);
    assert.equal(new Set(WAVE_OFF.map((w) => w.reason)).size, 3);
    assert.equal(new Set(WAVE_OFF.map((w) => w.label)).size, 3);
    assert.equal(WAVE_OFF[0].label, 'Not for me');
    for (const w of WAVE_OFF) {
      await answer(db, 'k-rota', 'reopen');
      assert.ok((await waiting()).includes('k-rota'));
      const res = await post({ id: 'k-rota', action: 'dismiss', reason: w.reason });
      assert.ok(!(await waiting()).includes('k-rota'));
      assert.equal(res.status, 200);
      assert.equal((await row('k-rota')).reason, w.reason);
      assert.equal((await row('k-rota')).history.at(-1)!.change, `You said: ${w.label}`);
    }
    const refused = await post({ id: 'k-kite', action: 'dismiss', reason: 'nope' });
    assert.equal(refused.status, 400);
    assert.deepEqual(await refused.json(), { ok: false });
    assert.equal((await row('k-kite')).status, 'open');
    assert.ok((await waiting()).includes('k-kite'));
  });

  test('a kept ask records its aim and its group name', async () => {
    const msg = (id: string, text: string): Msg => ({
      id,
      app: 'Slack',
      at: new Date().toISOString(),
      fromMe: false,
      conversation: 'Slack:Design',
      conversationName: 'Design',
      group: true,
      sender: 'Kai',
      text
    });
    const asked = msg('alert:51', 'Priya can you approve the banner?');
    await keep(db, {
      kind: 'ask',
      msg: asked,
      title: asked.text,
      why: 'someone asked',
      aim: 'named'
    });
    const kept = await db.query<{ aim: string; channel: string }>(
      `select aim, channel from keepers where id = 'k:alert:51:ask'`
    );
    assert.deepEqual(kept.rows, [{ aim: 'named', channel: 'Design' }]);

    // The sorter's kind stands over the rules' (2026-12-09); the aim is kept beside it.
    const told = msg('alert:52', 'Offsite dinner on Friday, Dana can you book it?');
    await keep(
      db,
      { kind: 'plan', msg: told, title: told.text, why: 'names Friday', aim: 'none' },
      { keep: true, kind: 'ask' }
    );
    const plan = await db.query<{ kind: string; aim: string }>(
      `select kind, aim from keepers where id like 'k:alert:52:%'`
    );
    assert.deepEqual(plan.rows, [{ kind: 'ask', aim: 'none' }]);
  });

  test('a kept ask from a one to one stores no group name', async () => {
    const asked: Msg = {
      id: 'whatsapp:61',
      app: 'WhatsApp',
      at: new Date().toISOString(),
      fromMe: false,
      conversation: 'wa:kai',
      conversationName: 'Kai',
      group: false,
      sender: 'Kai',
      text: 'Can you approve the banner?'
    };
    await keep(db, {
      kind: 'ask',
      msg: asked,
      title: asked.text,
      why: 'someone asked',
      aim: 'direct'
    });
    const kept = await db.query<{ aim: string; channel: string | null }>(
      `select aim, channel from keepers where id = 'k:whatsapp:61:ask'`
    );
    assert.deepEqual(kept.rows, [{ aim: 'direct', channel: null }]);
  });

  // An item due on a day with no time keeps it in `due_day` alone, and the table refuses a row with
  // both `due` and `due_day` set. So each date the list saves writes both columns, and Undo puts the
  // day back as a day. These go the way the window sends them: a save posts to the keepers route,
  // its Undo to the undo route.

  const DAY = '2026-12-03';
  const AT = '2026-12-05T14:00:00.000Z';
  /** The two kinds of date an item can have before: a day alone, and a time. */
  const BEFORE: Due[] = [{ day: DAY }, { at: '2026-12-03T09:00:00.000Z' }];

  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  /** The window's requests answered by the keepers and undo routes, as the running app answers them. */
  function toTheRoute() {
    globalThis.fetch = (async (path: string, init?: RequestInit) => {
      const event = { request: new Request(`http://127.0.0.1${path}`, init) };
      if (path === '/api/undo') return UNDO(event as Parameters<typeof UNDO>[0]);
      assert.equal(path, '/api/keepers');
      return POST(event as Parameters<typeof POST>[0]);
    }) as typeof fetch;
  }

  /** Ada's pear rota with the given date. */
  async function itemDue(kind: 'ask' | 'promise', due: Due) {
    await db.query(`delete from keepers where id = 'k-pear'`);
    await db.query(
      `insert into keepers (id, kind, title, who, found, due, due_day, committed)
       values ('k-pear', $1, 'Send the pear rota', 'Ada', now(), $2, $3, $4)`,
      [kind, 'at' in due ? due.at : null, 'day' in due ? due.day : null, kind === 'promise']
    );
  }

  /** The item's date as stored, both columns. */
  const stored = async () => {
    const r = (
      await db.query<{ due: Date | null; due_day: string | null; committed: boolean }>(
        `select due, due_day, committed from keepers where id = 'k-pear'`
      )
    ).rows[0];
    return { at: r.due?.toISOString() ?? null, day: r.due_day, committed: r.committed };
  };

  /** What a save shows: it holds on to the toast's Undo. */
  function onScreen() {
    let undo: (() => Promise<void>) | undefined;
    const view = {
      reload: () => {},
      toast: (_line: string, offered?: () => Promise<void>) => {
        if (offered) undo = offered;
      }
    };
    return {
      view,
      undo: async () => {
        assert.ok(undo, 'the save offered Undo');
        await undo();
      }
    };
  }

  /** A due as the two columns, for comparing with `stored`. */
  const columns = (due: Due | null) => ({
    at: due && 'at' in due ? due.at : null,
    day: due && 'day' in due ? due.day : null
  });

  test('New date on an item due on a day, or at a time, saves the time, and Undo puts back the date before and its history', async () => {
    toTheRoute();
    for (const before of BEFORE) {
      await itemDue('promise', before);
      const history = (await row('k-pear')).history;
      const shown = onScreen();
      assert.ok(await saveItem(itemSaves.newDate('k-pear', AT), shown.view));
      assert.deepEqual(
        await stored(),
        { at: AT, day: null, committed: true },
        `before ${JSON.stringify(before)}`
      );
      await shown.undo();
      assert.deepEqual(
        await stored(),
        { ...columns(before), committed: true },
        `before ${JSON.stringify(before)}`
      );
      assert.deepEqual((await row('k-pear')).history, history, 'no line for the date put back');
    }
  });

  test('No date on an item due on a day, or at a time, clears its date, and Undo puts it back', async () => {
    toTheRoute();
    for (const before of BEFORE) {
      await itemDue('promise', before);
      const shown = onScreen();
      assert.ok(await saveItem(itemSaves.newDate('k-pear', null), shown.view));
      assert.deepEqual(
        await stored(),
        { at: null, day: null, committed: true },
        `before ${JSON.stringify(before)}`
      );
      await shown.undo();
      assert.deepEqual(
        await stored(),
        { ...columns(before), committed: true },
        `before ${JSON.stringify(before)}`
      );
    }
  });

  test("I'll do it with a date on an ask due on a day, or at a time, takes it on at that time, and Undo puts the ask and its date back", async () => {
    toTheRoute();
    for (const before of BEFORE) {
      await itemDue('ask', before);
      const shown = onScreen();
      assert.ok(await saveItem(itemSaves.commit('k-pear', AT), shown.view));
      assert.deepEqual(
        await stored(),
        { at: AT, day: null, committed: true },
        `before ${JSON.stringify(before)}`
      );
      await shown.undo();
      assert.deepEqual(
        await stored(),
        { ...columns(before), committed: false },
        `before ${JSON.stringify(before)}`
      );
    }
  });

  test("I'll do it with no date on an ask due on a day, or at a time, takes it on with no date, and Undo puts the ask and its date back", async () => {
    toTheRoute();
    for (const before of BEFORE) {
      await itemDue('ask', before);
      const shown = onScreen();
      assert.ok(await saveItem(itemSaves.commit('k-pear', null), shown.view));
      assert.deepEqual(
        await stored(),
        { at: null, day: null, committed: true },
        `before ${JSON.stringify(before)}`
      );
      await shown.undo();
      assert.deepEqual(
        await stored(),
        { ...columns(before), committed: false },
        `before ${JSON.stringify(before)}`
      );
    }
  });

  test('It moved on an item due on a day, or at a time, saves the new time', async () => {
    toTheRoute();
    for (const before of BEFORE) {
      await itemDue('promise', before);
      await act('k-pear', 'move', { due: AT });
      assert.deepEqual(
        await stored(),
        { at: AT, day: null, committed: true },
        `before ${JSON.stringify(before)}`
      );
    }
  });
});

describe('list-act', () => {
  // What a list card sends for one action. `fetch` is replaced, so nothing leaves the test.

  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  /** Answers every request with ok, and keeps each request's path and body. */
  function answering() {
    const sent: { path: string; body: unknown }[] = [];
    globalThis.fetch = (async (path: string, init?: RequestInit) => {
      sent.push({ path, body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;
    return sent;
  }

  test('a wave-off sends its reason and no due date', async () => {
    const sent = answering();
    await act('k1', 'dismiss', { reason: 'not-mine' });
    assert.deepEqual(sent, [
      { path: '/api/keepers', body: { id: 'k1', action: 'dismiss', reason: 'not-mine' } }
    ]);
  });

  test('a new due date sends the date and no reason', async () => {
    const sent = answering();
    await act('k1', 'due', { due: '2026-12-01T09:00:00.000Z' });
    assert.deepEqual(sent, [
      { path: '/api/keepers', body: { id: 'k1', action: 'due', due: '2026-12-01T09:00:00.000Z' } }
    ]);
  });

  test('an action with neither sends only the item and the action', async () => {
    const sent = answering();
    await act('k1', 'done');
    assert.deepEqual(sent, [{ path: '/api/keepers', body: { id: 'k1', action: 'done' } }]);
  });
});

describe('list-plan-line', () => {
  // What a plan row on Your list says before how sure Uuli is: the day, who said it and the app it
  // came from. Every name here is made up.
  test('a plan row names who said it and the app it came from', () => {
    assert.equal(
      planLine({ due: null, due_day: null, who: 'Ada', app: 'WhatsApp' }),
      'Ada · WhatsApp'
    );
  });

  test('a plan row with a day puts the day first, then who and the app', () => {
    const parts = planLine({
      due: new Date(2026, 11, 4, 19, 30).toISOString(),
      due_day: null,
      who: 'Ada',
      app: 'WhatsApp'
    }).split(' · ');
    assert.equal(parts.length, 3);
    assert.deepEqual(parts.slice(1), ['Ada', 'WhatsApp']);
  });

  test('a plan on a day with no time says its weekday alone', () => {
    // Friday 4 December 2026, kept as a day: no time is made up for it, midnight or otherwise.
    assert.equal(
      planLine({ due: null, due_day: '2026-12-04', who: 'Ada', app: 'WhatsApp' }),
      'Friday · Ada · WhatsApp'
    );
  });

  test('a plan row leaves out what it does not know', () => {
    assert.equal(planLine({ due: null, due_day: null, who: null, app: 'Messages' }), 'Messages');
    assert.equal(planLine({ due: null, due_day: null, who: null, app: null }), '');
  });

  test('a plan row says its time as Home does on any locale', (t) => {
    // A 24-hour locale, as the menu bar's route may run with: the line must not follow it.
    t.mock.method(Date.prototype, 'toLocaleTimeString', () => '19:30');
    const line = planLine({
      due: new Date(2026, 11, 4, 19, 30).toISOString(),
      due_day: null,
      who: null,
      app: null
    });
    assert.match(line, /, 7:30 PM$/);
  });
});

describe('list-wave-off', () => {
  // An ask card's wave-off: one "Not for me" button at rest, and the reasons only once it is pressed.
  test('at rest an ask card shows one "Not for me" button and no reason', () => {
    assert.deepEqual(waveOffControls(false), [{ kind: 'open', label: 'Not for me' }]);
  });

  test('once "Not for me" is pressed, the reasons show in their order, then Cancel', () => {
    const open = waveOffControls(true);
    // "Say no" sits beside "No action needed": the ask stays, since an answer is still owed.
    assert.deepEqual(
      open.map((c) => c.label),
      ['Not for me', 'No action needed', 'Say no', 'Not important', 'Cancel']
    );
    assert.deepEqual(
      open.map((c) => c.kind),
      ['reason', 'reason', 'no', 'reason', 'cancel']
    );
    assert.deepEqual(
      open.flatMap((c) => (c.kind === 'reason' ? [{ reason: c.reason, label: c.label }] : [])),
      WAVE_OFF.map((w) => ({ reason: w.reason, label: w.label }))
    );
    assert.equal(open.at(-1)?.label, 'Cancel');
    // The opener gives way to the reasons, so two buttons named "Not for me" never show at once.
    assert.equal(open.filter((c) => c.label === 'Not for me').length, 1);
    assert.equal(
      open.some((c) => c.kind === 'open'),
      false
    );
  });
});
