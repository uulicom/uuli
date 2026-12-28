import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import type { UuliEvent } from '@uuli/contract';
import { Memory, RESET_FLOORS, type Db } from '../src/index.ts';
import { ONCE } from '../src/once.ts';
import { SCHEMA } from '../src/schema.ts';

/** Every once step, in order: an open runs each that has not run. */
const ALL_STEPS = ONCE.map((s) => s.name);

const folders: string[] = [];
const folder = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'uuli-log-test-'));
  folders.push(dir);
  return dir;
};
after(() => {
  for (const dir of folders) rmSync(dir, { recursive: true, force: true });
});

const event = (id: string, over: Partial<UuliEvent> = {}): UuliEvent => ({
  id: `${over.source ?? 'messages'}:${id}`,
  at: '2026-11-18T09:30:00.000Z',
  seen: '2026-11-18T09:31:00.000Z',
  source: 'messages',
  kind: 'message',
  handles: [],
  body: {},
  ...over
});

test('a thing to remember taken off your list stays off when memory reopens', async () => {
  const m = await Memory.temporary();
  await m.db.query(
    `insert into keepers (id, kind, title, committed) values ('k1', 'remember', 'Bring the kiln key', true)`
  );
  await m.db.query(`update keepers set committed = false where id = 'k1'`);
  await m.db.exec(SCHEMA);
  const r = await m.db.query<{ committed: boolean }>(
    `select committed from keepers where id = 'k1'`
  );
  assert.equal(r.rows[0].committed, false);
  await m.close();
});

// Every table the user's state lives in, read whole, so "unchanged" means every row and column.
const KEPT_TABLES = ['keepers', 'moments', 'chats', 'chat_messages', 'writing', 'guardrails'];
const KEPT_SETTINGS = {
  access: { apps: true },
  'mcp-token': 't0k',
  people: { 'sam@friends.example': 'Sam' },
  voice: { on: false },
  'writing-choice': { study: true },
  'bucket-overrides': { kiln: 'making' }
};

async function dump(db: Db, table: string): Promise<unknown[]> {
  return (await db.query(`select * from ${table} order by 1`)).rows;
}

async function count(m: Memory, table: string): Promise<number> {
  return (await m.db.query<{ n: number }>(`select count(*)::int as n from ${table}`)).rows[0].n;
}

test("the core swap's reset keeps the user's state, clears the rest, runs once, and flags only a used database", async () => {
  // Database A: a Mac that had Uuli set up, with the schema only, as before the swap.
  const dirA = folder();
  const db = await PGlite.create(dirA, { extensions: { vector } });
  await db.exec(SCHEMA);
  await db.exec(`
    insert into nodes (id, type, label) values ('item:1', 'item', 'Kiln log'), ('e:kiln', 'entity', 'kiln');
    insert into edges (src, dst, kind) values ('item:1', 'e:kiln', 'mentions');
    insert into guardrails (id, kind, phrase) values ('g1', 'never_say', 'my clinic');
    insert into runs (id, started_at, status) values ('r1', now(), 'done');
    insert into reveals (id, run_id, payload) values ('v1', 'r1', '{"headline": "A potter"}');
    insert into moments (id, at, source, kind, title) values ('m1', now(), 'messages', 'message', 'Sam');
    insert into keepers (id, kind, title, committed) values ('k1', 'promise', 'Glaze the bowls', true);
    insert into chats (id, title) values ('c1', 'Kiln');
    insert into chat_messages (id, chat_id, role, text) values ('cm1', 'c1', 'you', 'When is firing?');
    insert into writing (id, source, register, text) values ('w1', 'messages', 'texting', 'on my way');
    insert into events (id, at, seen, source, kind) values ('messages:1', now(), now(), 'messages', 'message');
  `);
  for (const [key, value] of Object.entries(KEPT_SETTINGS)) {
    await db.query(`insert into settings (key, value) values ($1, $2::jsonb)`, [
      key,
      JSON.stringify(value)
    ]);
  }
  await db.exec(`
    insert into settings (key, value) values
      ('portrait', '{"photo":"portrait.jpg"}'),
      ('summary', '"A potter who fires on Sundays"'),
      ('mirror', '{"insights": []}'),
      ('watch', '{"on": true, "cursors": {"imessage": 9}, "backfilled": true}'),
      ('writing-state', '{"cursors": {"git": "abc"}, "style": {"words": 7}, "guide": "short"}');
  `);
  const before = new Map<string, unknown[]>();
  for (const t of KEPT_TABLES) before.set(t, await dump(db, t));
  // A later step drops the all-day flag, so a kept item comes back with every other column.
  before.set(
    'keepers',
    (before.get('keepers') as Record<string, unknown>[]).map(({ all_day: _flag, ...k }) => k)
  );
  // A later step gives a rule saved before the three answers the answers its old default meant.
  before.set(
    'guardrails',
    (before.get('guardrails') as Record<string, unknown>[]).map((g) => ({
      ...g,
      groups: ['anyone I write to'],
      ai: 'may not read',
      screens: 'shown'
    }))
  );
  await db.close();

  let m = await Memory.open(dirA);
  assert.equal(await m.getSetting('portrait'), null);
  for (const t of KEPT_TABLES) assert.deepEqual(await dump(m.db, t), before.get(t), t);
  for (const [key, value] of Object.entries(KEPT_SETTINGS)) {
    assert.deepEqual(await m.getSetting(key), value, key);
  }
  for (const t of ['nodes', 'edges', 'runs', 'reveals', 'events']) {
    assert.equal(await count(m, t), 0, t);
  }
  assert.equal(await m.getSetting('summary'), null);
  assert.equal(await m.getSetting('mirror'), null);
  assert.deepEqual(await m.getSetting('watch'), { on: true });
  // The old watcher's cursor is kept as a floor, in the messages source's own cursor format; the
  // writing collector had no message cursor, so it has no floor.
  assert.deepEqual(await m.getSetting(RESET_FLOORS), { watch: { messages: '{"imessage": 9}' } });
  assert.deepEqual(await m.getSetting('writing-state'), {
    style: { words: 7 },
    guide: 'short'
  });
  assert.deepEqual(await m.getSetting('once'), ALL_STEPS);
  const flag = await m.getSetting<{ at: string }>('core-swap');
  assert.equal(typeof flag?.at, 'string');

  // Runs once: memory rebuilt after the reset survives the next open.
  await m.upsertNodes([{ id: 'item:2', type: 'item', label: 'Glaze recipes' }]);
  await m.close();
  m = await Memory.open(dirA);
  assert.equal((await m.node('item:2'))?.label, 'Glaze recipes');
  assert.deepEqual(await m.getSetting('once'), ALL_STEPS);
  await m.close();

  // Database B: opened for the first time, so the step runs and leaves no flag.
  const b = await Memory.open(folder());
  assert.deepEqual(await b.getSetting('once'), ALL_STEPS);
  assert.equal(await b.getSetting('core-swap'), null);
  assert.equal(await b.getSetting(RESET_FLOORS), null);
  await b.close();
});

test('the log counts new events, refreshes a logged body, and strips and prunes only up to a place', async () => {
  const m = await Memory.temporary();
  assert.equal(await m.headSeq(), 0);
  const first = [
    event('1', { body: { text: 'See you at the studio' } }),
    event('2', { kind: 'visit', source: 'browser.visits', body: { host: 'glaze.example' } })
  ];
  assert.equal(await m.appendEvents(first), 2);
  const head = await m.headSeq();
  assert.equal(await m.appendEvents([event('3', { body: { text: 'Kiln at six' } })]), 1);

  assert.equal(await m.stripText(['message'], head), 1);
  assert.deepEqual(
    (await m.events({ kinds: ['message'] })).map((e) => e.body),
    [{}, { text: 'Kiln at six' }]
  );
  // A re-read of a logged message puts its text back and adds no row.
  assert.equal(await m.appendEvents([first[0]]), 0);
  assert.deepEqual((await m.events({ kinds: ['message'], limit: 1 }))[0].body, {
    text: 'See you at the studio'
  });
  assert.deepEqual([...(await m.loggedIds(['messages:1', 'messages:9']))], ['messages:1']);

  assert.equal(await m.pruneEvents('visit', head), 1);
  assert.equal(await m.pruneEvents('message', 0), 0);
  assert.equal((await m.events()).length, 2);
  await m.close();
});

test('events match a source and its live readers, by time and place in the log', async () => {
  const m = await Memory.temporary();
  await m.appendEvents([
    event('1', { source: 'browser', kind: 'item', at: '2026-11-10T08:00:00.000Z' }),
    event('2', { source: 'browser.visits', kind: 'visit', at: '2026-11-12T08:00:00.000Z' }),
    event('3', { source: 'browserish', kind: 'visit', at: '2026-11-12T08:00:00.000Z' }),
    event('4', { source: 'git', kind: 'item', at: '2026-11-14T08:00:00.000Z' })
  ]);
  const ids = (es: { id: string }[]) => es.map((e) => e.id);
  assert.deepEqual(ids(await m.events({ sources: ['browser'] })), [
    'browser:1',
    'browser.visits:2'
  ]);
  assert.deepEqual(
    ids(await m.events({ from: '2026-11-11T00:00:00Z', to: '2026-11-13T00:00:00Z' })),
    ['browser.visits:2', 'browserish:3']
  );
  const [one] = await m.events({ sources: ['browser'], limit: 1 });
  assert.equal(one.at, '2026-11-10T08:00:00.000Z');
  assert.deepEqual(ids(await m.events({ afterSeq: one.seq, kinds: ['item'] })), ['git:4']);
  await m.close();
});

test('pages keep the log order and stop where the read began, even as new messages arrive', async () => {
  const m = await Memory.temporary();
  const rows = Array.from({ length: 1200 }, (_, i) => event(String(i)));
  await m.appendEvents(rows);
  const seen: string[] = [];
  let pages = 0;
  for await (const page of m.eventPages({ kinds: ['message'], afterSeq: 1 })) {
    if (++pages === 1) await m.appendEvents([event('late')]);
    seen.push(...page.map((e) => e.id));
  }
  assert.ok(pages > 1);
  assert.deepEqual(
    seen,
    rows.slice(1).map((e) => e.id)
  );
  assert.equal((await m.events({ throughSeq: 1 }))[0].id, rows[0].id);
  await m.close();
});

test('a snapshot gives the latest scan event per item, and a gone item has no item', async () => {
  const m = await Memory.temporary();
  const item = (label: string) => ({
    source: 'git',
    kind: 'repo',
    key: '/work/kiln',
    label,
    text: label,
    weight: 1
  });
  await m.appendEvents([
    event('a@1', { source: 'git', kind: 'item', body: { itemId: 'a', item: item('kiln') } }),
    event('b@1', { source: 'git', kind: 'item', body: { itemId: 'b', item: item('glaze') } }),
    event('a@2', { source: 'git', kind: 'item', body: { itemId: 'a', item: item('kiln two') } }),
    event('b@2:gone', { source: 'git', kind: 'gone', body: { itemId: 'b' } }),
    event('live', { source: 'git', kind: 'commit', body: { sha: 'abc' } })
  ]);
  const rows = await m.snapshot(['git']);
  assert.deepEqual(
    rows.map((r) => [r.itemId, r.gone, r.item?.label ?? null]),
    [
      ['a', false, 'kiln two'],
      ['b', true, null]
    ]
  );
  assert.deepEqual(await m.snapshot(['files']), []);
  await m.close();
});

test('forgetting a source removes its events, moments and writing, and the summary counts by source, writing too', async () => {
  const m = await Memory.temporary();
  await m.appendEvents([
    event('1', { source: 'browser', at: '2026-11-10T08:00:00.000Z' }),
    event('2', { source: 'browser.visits', at: '2026-11-12T08:00:00.000Z' }),
    event('3', { source: 'git' })
  ]);
  await m.db.exec(`
    insert into moments (id, at, source, kind, title) values
      ('m1', '2026-11-13T08:00:00Z', 'browser', 'visit', 'glaze.example'),
      ('m2', '2026-11-13T08:00:00Z', 'messages', 'message', 'Sam');
    insert into writing (id, source, register, text, added) values
      ('w1', 'documents', 'long-form', 'notes', '2026-11-19T10:00:00Z'),
      ('w2', 'messages', 'texting', 'ok', '2026-11-12T08:00:00Z'),
      ('w3', 'videos', 'spoken', 'hello', '2026-11-14T08:00:00Z'),
      ('w4', 'prompts', 'prompt', 'fix it', '2026-11-20T08:00:00Z');
  `);
  // A kind that holds only writing counts as read; writing with no owning kind is not counted.
  assert.deepEqual(
    await m.sourceSummary({ documents: 'files', videos: 'files', messages: 'messages' }),
    [
      { source: 'browser', events: 2, moments: 1, writing: 0 },
      { source: 'files', events: 0, moments: 0, writing: 2 },
      { source: 'git', events: 1, moments: 0, writing: 0 },
      { source: 'messages', events: 0, moments: 1, writing: 1 }
    ]
  );
  assert.deepEqual(await m.forgetSource('browser', ['documents']), {
    events: 2,
    moments: 1,
    writing: 1,
    passages: 0,
    claims: 0,
    calendar: 0
  });
  assert.deepEqual(
    (await m.events()).map((e) => e.id),
    ['git:3']
  );
  assert.deepEqual([...(await m.writingIds())].sort(), ['w2', 'w3', 'w4']);
  await m.close();
});

test('a processor writes things through its writer, finds them by handle, and its replay deletes only its own', async () => {
  const m = await Memory.temporary();
  const people = m.writer('uuli.people');
  const id = await people.thing({
    kind: 'person',
    name: 'Sam Rivera',
    aliases: ['Sam'],
    handles: ['sam@friends.example'],
    firstSeen: '2026-11-01T10:00:00.000Z',
    lastSeen: '2026-11-18T10:00:00.000Z'
  });
  assert.equal(id, 'e:sam-rivera');
  await m.writer('uuli.things').thing({
    kind: 'project',
    name: 'Kiln',
    aliases: [],
    handles: ['/work/kiln'],
    firstSeen: '2026-11-01T10:00:00.000Z',
    lastSeen: '2026-11-01T10:00:00.000Z'
  });
  assert.deepEqual(await people.thingByHandle('sam@friends.example'), {
    id: 'e:sam-rivera',
    kind: 'person',
    name: 'Sam Rivera',
    aliases: ['Sam'],
    handles: ['sam@friends.example'],
    firstSeen: '2026-11-01T10:00:00.000Z',
    lastSeen: '2026-11-18T10:00:00.000Z'
  });
  assert.equal(await people.thingByHandle('nobody@friends.example'), null);
  // People are kept out of the map.
  assert.deepEqual(
    (await m.graph()).nodes.map((n) => n.id),
    ['e:kiln']
  );
  assert.equal(await m.deleteThingsBy('uuli.people'), 1);
  assert.equal(await m.node('e:sam-rivera'), null);
  assert.ok(await m.node('e:kiln'));
  await m.close();
});

test('entity names keep weight order across pages and stop on cancellation', async (t) => {
  const m = await Memory.temporary();
  t.after(() => m.close());
  await m.db.query(
    `insert into nodes (id, type, label, weight, hidden)
     select 'e:' || i, 'entity', 'Studio ' || i, i, i = 3001 from generate_series(1, 3001) i`
  );
  await m.upsertNodes([{ id: 'other', type: 'item', label: 'Other' }]);
  const names = await m.entityNames();
  assert.deepEqual(
    names.map((n) => n.id),
    Array.from({ length: 3000 }, (_, i) => 'e:' + (3000 - i))
  );
  const stop = new AbortController();
  const query = m.db.query.bind(m.db);
  const reads = t.mock.method(m.db, 'query', async (...args: Parameters<typeof query>) => {
    const page = await query(...args);
    stop.abort();
    return page;
  });
  await assert.rejects(m.entityNames(stop.signal), { name: 'AbortError' });
  assert.equal(reads.mock.callCount(), 1);
});

test('nodes are found by whole words, scored by how many they hold, and hidden ones never', async () => {
  const m = await Memory.temporary();
  await m.upsertNodes([
    { id: 'a', type: 'item', label: 'Kiln schedule', text: 'Firing the glaze kiln', weight: 1 },
    { id: 'b', type: 'item', label: 'Kilns of Europe', text: 'A glaze guide', weight: 9 },
    { id: 'c', type: 'item', label: 'Glaze (kiln) notes', weight: 5, hidden: true },
    { id: 'd', type: 'item', label: 'Glaze test', weight: 2 }
  ]);
  const hits = await m.wordNodes(['kiln', 'glaze'], 10);
  assert.deepEqual(
    hits.map((h) => [h.id, h.score]),
    [
      ['a', 2],
      ['b', 1],
      ['d', 1]
    ]
  );
  assert.deepEqual(await m.wordNodes(['(kiln)'], 10), []);
  await m.setHidden([{ id: 'a', hidden: true, category: 'health' }]);
  assert.deepEqual(
    (await m.wordNodes(['kiln'], 10)).map((h) => h.id),
    []
  );
  assert.equal((await m.node('a'))?.category, 'health');
  await m.close();
});

test('a late whole-word hit outranks earlier hits and ties keep id order across pages', async (t) => {
  const m = await Memory.temporary();
  t.after(() => m.close());
  await m.db.query(
    `insert into nodes (id, type, label, text, weight, hidden)
     select lpad(i::text, 5, '0'), 'item', 'Studio', case when i in (1, 9000) then 'notes' else '' end,
            case when i = 1 then 100 when i in (5, 5000, 8999) then 5 else 0 end, i = 1
     from generate_series(1, 9000) i`
  );
  const top = await m.wordNodes(['studio', 'NOTES'], 3);
  assert.deepEqual(
    top.map((n) => [n.id, n.score]),
    [
      ['09000', 2],
      ['00005', 1],
      ['05000', 1]
    ]
  );
  assert.deepEqual(await m.wordNodes(['unmentioned'], 3), []);
});

test('the same question gives the same nodes in the same order, however the nodes were written', async () => {
  // Every node sits at one of two points, so most of them tie on the score: only the order of
  // ties tells the two databases apart.
  const near = Array.from({ length: 384 }, (_, i) => (i === 0 ? 1 : 0));
  const far = Array.from({ length: 384 }, (_, i) => (i === 0 ? 0.6 : i === 1 ? 0.8 : 0));
  const nodes = Array.from({ length: 40 }, (_, i) => ({
    id: `n${String(i).padStart(2, '0')}`,
    type: 'item' as const,
    label: `Node ${i}`,
    hidden: false,
    embedding: i % 3 === 0 ? far : near
  }));
  const ids = async (written: typeof nodes): Promise<string[]> => {
    const m = await Memory.temporary();
    for (const n of written) await m.upsertNodes([n]);
    const hits = (await m.search(near, { limit: 20 })).map((h) => h.id);
    await m.close();
    return hits;
  };
  const forwards = await ids(nodes);
  assert.deepEqual(forwards, await ids([...nodes].reverse()));
  // Ties go to the lower id.
  assert.deepEqual(forwards.slice(0, 3), ['n01', 'n02', 'n04']);
});

test('identical events and calendar reads keep their row versions', async () => {
  const m = await Memory.temporary();
  try {
    const item = event('repeat', { body: { a: 1, b: 2 } });
    const read = {
      from: item.at,
      to: item.seen,
      readAt: item.seen,
      rows: [
        {
          id: 'test',
          series: null,
          title: 'Pottery',
          at: item.at,
          end: null,
          allDay: false,
          day: null,
          calendar: null,
          location: null,
          invited: false,
          cancelled: false,
          people: 0,
          readAt: item.seen
        }
      ]
    };
    const versions = async () =>
      (
        await m.db.query(
          'select xmin::text from events union all select xmin::text from calendar_ahead'
        )
      ).rows;
    assert.equal(await m.appendEvents([item]), 1);
    await m.replaceCalendarAhead(read);
    const before = await versions();
    for (let i = 0; i < 10; i++) {
      assert.equal(await m.appendEvents([{ ...item, body: { b: 2, a: 1 } }]), 0);
      await m.replaceCalendarAhead(read);
    }
    const later = '2026-11-19T09:31:00.000Z';
    await m.replaceCalendarAhead({
      ...read,
      readAt: later,
      rows: [{ ...read.rows[0], readAt: later }]
    });
    assert.equal((await m.calendarAhead({ ids: ['test'] }))[0].readAt, later);
    assert.deepEqual(await versions(), before);
    await m.replaceCalendarAhead({ ...read, rows: [{ ...read.rows[0], location: 'Studio' }] });
    assert.equal((await m.calendarAhead({ ids: ['test'] }))[0].location, 'Studio');
    await m.replaceCalendarAhead({ ...read, rows: [] });
    assert.deepEqual(await m.calendarAhead({ ids: ['test'] }), []);
  } finally {
    await m.db.close();
  }
});

test('ordinary maintenance keeps data and runs at most daily', async () => {
  const { vacuumMemory } = await import('../src/maintenance.ts');
  const m = await Memory.temporary();
  try {
    await m.appendEvents([event('keep')]);
    assert.equal(await vacuumMemory(m.db, 1000), true);
    assert.equal(await vacuumMemory(m.db, 1001), false);
    assert.equal(await vacuumMemory(m.db, 86401000), true);
    assert.equal((await m.events({})).length, 1);
  } finally {
    await m.close();
  }
});
