// One order, read whole on every read: `orderList` places each open item from the list, the
// picture of the user and the calendar as they are now, so an answer, a change to the list or a
// clock tick shows on the next read with no job run between, and a picture that cannot be read
// leaves every item placed. Every item is invented.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, beforeEach, mock, test } from 'node:test';
import type { AccessChoice } from '@uuli/contract';
import type { Ordered } from '#lib/keepers/order-types.ts';
import { useThrowawayHome } from './home.ts';
import { call } from './mcp-call.ts';

useThrowawayHome('one-order', { closeMemory: true });

const { memory } = await import('@uuli/memory');
const { orderList } = await import('#lib/server/order/index.ts');
const { answerCare, syncInferred } = await import('#lib/server/cares/store.ts');
const { tomorrowMorning } = await import('#lib/server/watch/keepers.ts');
const { useCliRunner } = await import('#lib/server/ai/run.ts');
const { fakeCli } = await import('./fake-cli.ts');
const { POST: keepersPost } = await import('../src/routes/api/keepers/+server.ts');
const { POST: undoPost } = await import('../src/routes/api/undo/+server.ts');
const { GET: menuGet } = await import('../src/routes/api/menu/+server.ts');
const ready = await import('#lib/server/ready/index.ts');

// No row asks an AI; a stand-in answers if one ever does.
const access: AccessChoice = { sources: {}, folders: [], agent: { cli: 'claude' } };
useCliRunner(fakeCli(() => ({ text: 'never asked' })).runner);
after(() => useCliRunner(null));

/** A local time in November 2026. */
const at = (day: number, hour: number, min = 0) => new Date(2026, 10, day, hour, min, 0, 0);
const NOW = at(24, 14);

// Each row starts from an empty list and no cares, so Now has room.
beforeEach(async () => {
  const mem = await memory();
  await mem.setSetting('access', access);
  const db = mem.db;
  await db.query(`delete from keepers`);
  await db.query(`delete from cares`);
});

/** Where the order puts one item at `now`. */
const placeOf = async (id: string, now: Date) =>
  (await orderList(now)).ordered.items.find((p) => p.id === id)?.place;

test('saying yes to a care lifts its open item on the next read', async () => {
  // Uuli asks whether messages from Sam should always reach the user: not sure enough to use yet.
  await syncInferred(
    [
      {
        id: 'people:quick:sam',
        area: 'people',
        statement: 'You answer Sam quickly',
        question: 'Should messages from Sam always reach you?',
        who: 'Sam',
        evidence: [],
        score: 70
      }
    ],
    NOW
  );
  const read = {
    job: 'Send Sam the harbour plans',
    needs: [],
    deadline: null,
    stakes: 'high',
    touches: [],
    score: 60,
    by: 'rules'
  };
  // A promise, placed by weight alone: an ask waiting on the user never waits, care or not. Found
  // on the row's own clock, not the run's, so a run on another date reads it the same.
  await (
    await memory()
  ).db.query(
    `insert into keepers (id, kind, title, who, title_by, about, found)
     values ('k-sam', 'promise', 'Send the harbour plans', 'Sam', 'you', $1, $2)`,
    [JSON.stringify(read), at(24, 9).toISOString()]
  );
  assert.equal(await placeOf('k-sam', NOW), 'wait');

  assert.equal(await answerCare('people:quick:sam', 'yes', NOW), true);

  assert.equal(await placeOf('k-sam', NOW), 'today');
});

test("Ask me tomorrow brings an item back at 9 AM on the calendar's next day", async () => {
  const cases: [Date, Date][] = [
    [at(23, 23), at(24, 9)],
    [at(23, 23, 59), at(24, 9)],
    [at(24, 0, 1), at(25, 9)],
    [at(24, 3, 59), at(25, 9)],
    // Not half an hour later: a press after the day started waits until the next morning.
    [at(24, 8, 30), at(25, 9)]
  ];
  for (const [pressed, back] of cases)
    assert.deepEqual(tomorrowMorning(pressed), back, `pressed ${pressed.toString().slice(0, 21)}`);

  // An overdue ask from Lee, asked about tomorrow at 11 PM: under Can wait until that minute, then
  // back in its place. Found the day before it was due, so it is still a live ask when read.
  await (
    await memory()
  ).db.query(
    `insert into keepers (id, kind, title, who, title_by, due, quiet_until, found)
     values ('k-lee', 'ask', 'Check the ferry times', 'Lee', 'them', $1, $2, $3)`,
    [at(22, 9).toISOString(), tomorrowMorning(at(23, 23)).toISOString(), at(21, 9).toISOString()]
  );
  assert.equal(await placeOf('k-lee', at(24, 8, 59)), 'wait');
  assert.equal(await placeOf('k-lee', at(24, 9)), 'now');
});

const HOUR = 3_600_000;
/** An overdue promise to Sam in the user's own words, which the order marks Slipping. */
async function slippingPromise(id: string) {
  await (
    await memory()
  ).db.query(
    `insert into keepers (id, kind, title, who, app, conversation, due, committed, status, found, title_by)
     values ($1, 'promise', 'Send Sam the tide tables', 'Sam', 'Messages', '+15550002222', $2, true, 'open', now(), 'you')`,
    [id, new Date(Date.now() - 48 * HOUR).toISOString()]
  );
}
// The routes act on the real clock, so the order is read at the real time.
const slipsNow = async (id: string) =>
  (await orderList(new Date())).ordered.items.find((p) => p.id === id)?.mark === 'slipping';

test('Done, a new date or Ask me tomorrow clear the Slipping mark at once, and Undo brings it back', async () => {
  const id = 'k-slip-late';
  await slippingPromise(id);
  const act = async (action: string, due?: string) => {
    const request = new Request('http://127.0.0.1/api/keepers', {
      method: 'POST',
      body: JSON.stringify({ id, action, due })
    });
    const res = await keepersPost({ request } as Parameters<typeof keepersPost>[0]);
    const answer = (await res.json()) as { ok: boolean; undo: string | null };
    assert.equal(answer.ok, true);
    assert.ok(answer.undo, 'the change answers its Undo');
    return answer.undo;
  };
  /** The toast's Undo: the handle the change answered, posted to the undo route. */
  const undo = async (handle: string) => {
    const request = new Request('http://127.0.0.1/api/undo', {
      method: 'POST',
      body: JSON.stringify({ undo: handle })
    });
    const res = await undoPost({ request } as Parameters<typeof undoPost>[0]);
    assert.deepEqual(await res.json(), { ok: true });
  };
  assert.equal(await slipsNow(id), true);

  const mem = await memory();
  const row = async () =>
    (await mem.db.query<Record<string, unknown>>(`select * from keepers where id = $1`, [id]))
      .rows[0];
  const { quiet_until: _q, history: _h, ...asked } = await row();
  const quiet = await act('quiet');
  assert.equal(await slipsNow(id), false);
  const { quiet_until, history: _hq, ...quieted } = await row();
  assert.ok(quiet_until instanceof Date);
  assert.equal(quiet_until.getTime(), tomorrowMorning(new Date()).getTime());
  // Ask me tomorrow writes the quiet time and the history only: never the title or whose it is.
  assert.deepEqual(quieted, asked);

  await undo(quiet);
  assert.equal(await slipsNow(id), true);
  const done = await act('done');
  assert.equal(await slipsNow(id), false);
  // Undo of Done: the item keeps its past due date, so it is slipping again.
  await undo(done);
  assert.equal(await slipsNow(id), true);
  await act('due', new Date(Date.now() + 7 * 24 * HOUR).toISOString());
  assert.equal(await slipsNow(id), false);
});

test('a change from your AI and its Undo move the Slipping mark at once', async () => {
  const id = 'k-slip-ai';
  await slippingPromise(id);
  assert.equal(await slipsNow(id), true);
  await (await memory()).setSetting('access', { ...access, aiSeesList: true });

  // close_item through the MCP server, with its token, as the connected AI calls it.
  assert.match(await call('close_item', { id, how: 'done' }), new RegExp(`^Closed ${id} as done`));
  assert.equal(await slipsNow(id), false);

  const request = new Request('http://127.0.0.1/api/keepers', {
    method: 'POST',
    body: JSON.stringify({ id, action: 'undo-ai' })
  });
  const undone = await keepersPost({ request } as Parameters<typeof keepersPost>[0]);
  assert.equal(((await undone.json()) as { ok: boolean }).ok, true);
  assert.equal(await slipsNow(id), true);
});

test('a reply Uuli sent clears the Slipping mark on its item at once', async () => {
  const id = 'k-slip-sent';
  await slippingPromise(id);
  assert.equal(await slipsNow(id), true);
  // A held reply whose 10 seconds are up, sent through a stand-in for Messages.
  await (
    await memory()
  ).db.query(
    `insert into ready (id, item_id, channel, app, to_name, to_handle, text, draft, status)
     values ('r-sent', $1, 'messages', 'Messages', 'Sam', '+15550002222', 'Sending them now', 'Sending them now', 'sending')`,
    [id]
  );
  ready.useSender(async () => 'sent');
  try {
    assert.equal(await ready.sendNow('r-sent'), 'sent');
  } finally {
    ready.useSender(null);
  }
  assert.equal(await slipsNow(id), false);
});

test('Slipping is worked out when it is read, so an item asked about tomorrow wears it the minute it comes back', async () => {
  const mem = await memory();
  // Due at 9 AM on the 23rd, all to Sam: one asked about tomorrow until 9 AM on the 24th, one
  // never asked about, one done.
  const rows: [string, string, string | null, string][] = [
    ['k-read-asked', 'Return the brass compass', at(24, 9).toISOString(), 'open'],
    ['k-read-late', 'Post the harbour map', null, 'open'],
    ['k-read-done', 'Mend the sail bag', null, 'done']
  ];
  for (const [id, title, quiet, status] of rows)
    await mem.db.query(
      `insert into keepers (id, kind, title, who, due, committed, status, quiet_until, found, title_by)
       values ($1, 'promise', $2, 'Sam', $3, false, $4, $5, now(), 'you')`,
      [id, title, at(23, 9).toISOString(), status, quiet]
    );
  const nudged = async (now: Date) =>
    (await orderList(now)).ordered.items.filter((p) => p.nudge).map((p) => p.id);
  assert.deepEqual(await nudged(at(24, 8, 59)), ['k-read-late']);
  assert.deepEqual((await nudged(at(24, 9))).sort(), ['k-read-asked', 'k-read-late']);

  // The menu bar reads the same order on its own clock.
  const menu = async () => (await (await menuGet()).text()).split('\n')[0];
  mock.timers.enable({ apis: ['Date'], now: at(24, 8, 59) });
  try {
    assert.equal(await menu(), '1 promise overdue: Post the harbour map');
    mock.timers.setTime(at(24, 9).getTime());
    assert.match(await menu(), /^2 promises overdue: /);
  } finally {
    mock.timers.reset();
  }
});

test('with "Mark promises that are slipping" off, nothing is marked or nudged on Home or the menu bar, until it is on again', async (t) => {
  const { GET: slipGet, POST: slipPost } = await import('../src/routes/api/slipping/+server.ts');
  const { GET: orderGet } = await import('../src/routes/api/keepers/order/+server.ts');
  const id = 'k-slip-switch';
  await (
    await memory()
  ).db.query(
    `insert into keepers (id, kind, title, who, due, committed, status, found, title_by)
     values ($1, 'promise', 'Send Sam the field notes', 'Sam', $2, true, 'open', now(), 'you')`,
    [id, new Date(Date.now() - 30 * HOUR).toISOString()]
  );
  const post = (on: unknown) =>
    slipPost({
      request: new Request('http://127.0.0.1/api/slipping', {
        method: 'POST',
        body: JSON.stringify({ on })
      })
    } as Parameters<typeof slipPost>[0]);
  t.after(() => post(true));
  const isOn = async () => ((await (await slipGet()).json()) as { on: boolean }).on;
  // The routes act on the real clock, so the order is read at the real time.
  const fromOrder = async () =>
    (await orderList(new Date())).ordered.items.find((p) => p.id === id);
  const fromHome = async () =>
    ((await (await orderGet()).json()) as { ordered: Ordered }).ordered.items.find(
      (p) => p.id === id
    );
  const menu = async () => await (await menuGet()).text();
  const OVERDUE_LINE = /^1 promise overdue: Send Sam the field notes$/m;

  assert.equal(await isOn(), true);
  for (const p of [await fromOrder(), await fromHome()]) {
    assert.equal(p?.mark, 'slipping');
    assert.equal(p?.nudge, true);
  }
  assert.match(await menu(), OVERDUE_LINE);

  await post(false);
  assert.equal(await isOn(), false);
  for (const p of [await fromOrder(), await fromHome()]) {
    assert.ok(p, 'the item is still on the list');
    assert.equal(p.mark, null, 'no Slipping mark');
    assert.equal(p.nudge, false, 'no New date or Ask me tomorrow');
    assert.equal(p.group, 'overdue', 'its date still says overdue');
  }
  // The line was there while on, so its absence here is the switch, not a reworded line.
  assert.doesNotMatch(await menu(), /promises? overdue: /);

  await post(true);
  assert.equal((await fromOrder())?.mark, 'slipping');
  assert.match(await menu(), OVERDUE_LINE);

  await assert.rejects(post('yes'), (e: { status?: number }) => e.status === 400);
  assert.equal(await isOn(), true, 'a refused switch changes nothing');
});

test("the user's own screens read a clash line with the calendar event's title", async () => {
  const { GET: orderGet } = await import('../src/routes/api/keepers/order/+server.ts');
  const db = (await memory()).db;
  // The route reads the real clock: two days ahead at 10 AM is inside the order's calendar window
  // whatever the hour, and never today.
  const now = new Date();
  const at = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2, 10).toISOString();
  await db.query(
    `insert into keepers (id, kind, title, app, due, found, confidence)
     values ('k-clash', 'plan', 'Pick up the lanterns', 'Messages', $1, now(), 'heard')`,
    [at]
  );
  // The user's own event, on the calendar ahead as the calendar's processor writes it.
  const { nodesAsCalendar } = await import('./claims-seed.ts');
  await nodesAsCalendar(
    [
      {
        id: 'm-clash',
        label: 'Harbour gala rehearsal',
        at,
        facts: { invited: false, minutes: 60 }
      }
    ],
    now
  );
  try {
    // Home, Your list and the sidebar read the list and its order from this route alone.
    const { ordered } = (await (await orderGet()).json()) as { ordered: Ordered };
    const why = ordered.items.find((p) => p.id === 'k-clash')?.why ?? '';
    assert.match(why, /clashes with Harbour gala rehearsal at 10 AM/, why);
  } finally {
    await db.query(`delete from calendar_ahead`);
  }
});

test("the switch's words in Settings say Slipping shows once a promise is late, and the nudge from a day before", () => {
  const svelte = readFileSync(
    new URL('../src/lib/settings/Slipping.svelte', import.meta.url),
    'utf8'
  );
  // What the user reads: the markup after the script, without its tags.
  const shown = svelte
    .slice(svelte.indexOf('</script>') + '</script>'.length)
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ');
  assert.match(shown, /shows Slipping on Home and in the menu bar once it is late/);
  assert.match(shown, /New date and Ask me tomorrow from a day before/);
});

test('when the picture cannot be read, every item is still placed and the order says the picture is missing', async (t) => {
  await slippingPromise('k-late');
  await (
    await memory()
  ).db.query(
    `insert into keepers (id, kind, title, who, title_by, found)
     values ('k-ask', 'ask', 'Check the ferry times', 'Lee', 'them', now())`
  );
  const picture = await import('../src/lib/server/picture/index.ts');
  t.mock.module('#lib/server/picture/index.ts', {
    exports: {
      ...picture,
      readPicture: async () => {
        throw new Error('the cares could not be read');
      }
    }
  });
  const logged = t.mock.method(console, 'error', () => {});
  // A fresh copy of the loader picks up the failing picture; the query only makes Node load it
  // again, so its exports are index.ts's.
  const fresh = '../src/lib/server/order/index.ts?picture-fails';
  const { orderList: failing } = (await import(
    fresh
  )) as typeof import('../src/lib/server/order/index.ts');

  const { open, ordered } = await failing(at(24, 14));

  assert.deepEqual(ordered.partial, ['picture']);
  assert.deepEqual(ordered.items.map((p) => p.id).sort(), open.map((k) => k.id).sort());
  assert.deepEqual(ordered.items.map((p) => p.id).sort(), ['k-ask', 'k-late']);
  assert.ok(logged.mock.calls.some((c) => String(c.arguments[0]).includes('picture')));
});
