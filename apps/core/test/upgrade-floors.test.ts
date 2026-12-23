// The update from the old watcher: its one-time reset empties the log and every cursor, so the
// first read looks a year back. What the old watcher and the old writing collector had read, a
// past breather's gap included, must still stay out of the Day, the list and the writing study.
// Each state below starts from the settings the old version left, runs the one-time reset as an
// updated database does on first open, then reads a made-up home. Every name and address is made
// up; nothing runs lsappinfo or osascript. The list takes no line here: with no AI sorting, it
// reads no words (docs/decisions/2026-12-09_the-list-reads-no-words-without-your-ai.md), and the
// same messages floor feeds the Day and the list.
import '../../../packages/platform/test/mac-fixtures.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import type { AccessChoice } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';
import { byPlace } from './fake-embed.ts';

const dir = useThrowawayHome('upgrade-floors', { tmp: true });
process.env.UULI_SCAN_HOME = join(dir, 'home-0');

const { memory, RESET_FLOORS } = await import('@uuli/memory');
const { NOTIFICATIONS_DB, WHATSAPP_DB } = await import('@uuli/funnel');
// The once steps are memory's own; an updated database runs them on first open. This test opens
// memory first, so it runs them again by hand after seeding what the old version left.
const { applyOnce } = await import('../../../packages/memory/src/once.ts');
const { useEmbedder } = await import('@uuli/models');
const { setWatch, sweepNow } = await import('#lib/server/watch/sweep.ts');
const { refreshCorpus } = await import('#lib/server/writing/corpus.ts');
const { forgetState } = await import('#lib/server/writing/state.ts');

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const NOW = new Date();
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const ahead = (ms: number) => new Date(NOW.getTime() + ms);

const ROBIN = 'robin@example.com';

let homes = 0;
let home = '';

beforeEach(async () => {
  home = join(dir, `home-${++homes}`);
  mkdirSync(home, { recursive: true });
  process.env.UULI_SCAN_HOME = home;
  const mem = await memory();
  await mem.resetGathered();
  for (const key of ['watch', 'writing-choice', 'once'])
    await mem.db.query(`delete from settings where key = $1`, [key]);
});

// The writing study embeds what it keeps: each text its own direction, so none is a near copy.
before(() => useEmbedder(byPlace));
after(() => useEmbedder(null));

const ACCESS: AccessChoice = {
  sources: {},
  folders: [],
  deep: { documents: false, searches: false, aiPrompts: false, fullDisk: false, messages: true }
};

// ---------------------------------------------------------------------------
// Made-up stores in the home

const sqlite = (file: string, sql: string) => {
  mkdirSync(dirname(file), { recursive: true });
  execFileSync('/usr/bin/sqlite3', [file], { input: sql });
};

const appleSeconds = (d: Date) => Math.floor(d.getTime() / 1000) - 978_307_200;
const chatDbPath = () => join(home, 'Library', 'Messages', 'chat.db');

/** A Messages database with one one-to-one chat with Robin. */
function chatDb(): void {
  sqlite(
    chatDbPath(),
    `create table handle (ROWID integer primary key, id text);
create table chat (ROWID integer primary key, chat_identifier text, display_name text, style integer);
create table chat_message_join (chat_id integer, message_id integer);
create table message (ROWID integer primary key, guid text, date integer, is_from_me integer, text text, attributedBody blob,
  handle_id integer, associated_message_type integer default 0, item_type integer default 0, thread_originator_guid text);
insert into handle values (1, '${ROBIN}');
insert into chat values (1, '${ROBIN}', null, 45);`
  );
}

/** One message per row. Robin's are asks, so each would become a keeper; the user's are lines. */
type Row = { row: number; at: Date; fromMe?: boolean };

/** A different thing per row, so no two asks read as one. */
const THINGS = ['map', 'tent', 'kayak', 'lantern', 'camera', 'thermos'];

const textOf = (r: Row) =>
  r.fromMe
    ? `I will bring the ${THINGS[r.row - 1]} and the folding chairs to the harbor`
    : `Can you bring the ${THINGS[r.row - 1]} for the harbor walk?`;

function addMessages(rows: Row[]): void {
  sqlite(
    chatDbPath(),
    rows
      .map((r) => {
        const ns = BigInt(appleSeconds(r.at)) * 1_000_000_000n;
        return `insert into message (ROWID, date, is_from_me, text, handle_id) values (${r.row}, ${ns}, ${r.fromMe ? 1 : 0}, '${textOf(r)}', 1);
insert into chat_message_join values (1, ${r.row});`;
      })
      .join('\n')
  );
}

/** WhatsApp's store, one one-to-one chat with Robin, one message per row. */
function whatsAppDb(rows: Row[]): void {
  sqlite(
    join(home, WHATSAPP_DB),
    [
      'create table ZWACHATSESSION (Z_PK integer primary key, ZCONTACTJID text, ZPARTNERNAME text, ZSESSIONTYPE integer);',
      'create table ZWAGROUPMEMBER (Z_PK integer primary key, ZCONTACTNAME text);',
      `create table ZWAMESSAGE (Z_PK integer primary key, ZMESSAGEDATE real, ZISFROMME integer, ZTEXT text, ZPUSHNAME text,
  ZCHATSESSION integer, ZGROUPMEMBER integer, ZMESSAGETYPE integer);`,
      "insert into ZWACHATSESSION values (1, '15550100100@s.whatsapp.net', 'Robin Fictional', 0);",
      ...rows.map(
        (r) =>
          `insert into ZWAMESSAGE values (${r.row}, ${appleSeconds(r.at)}, ${r.fromMe ? 1 : 0}, '${textOf(r)}', null, 1, null, 0);`
      )
    ].join('\n')
  );
}

/** Notification Center's store: one Slack alert from Robin per row, each a plist in XML. */
function alertsDb(rows: Row[]): void {
  const plist = (text: string) =>
    Buffer.from(
      '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>req</key><dict>' +
        `<key>titl</key><string>Robin Fictional</string><key>body</key><string>${text}</string>` +
        '</dict></dict></plist>'
    ).toString('hex');
  sqlite(
    join(home, NOTIFICATIONS_DB),
    [
      'create table app (app_id integer primary key, identifier text);',
      'create table record (rec_id integer primary key, app_id integer, delivered_date real, data blob);',
      "insert into app values (1, 'com.tinyspeck.slackmacgap');",
      ...rows.map(
        (r) =>
          `insert into record values (${r.row}, 1, ${appleSeconds(r.at)}, X'${plist(textOf(r))}');`
      )
    ].join('\n')
  );
}

const chromiumTime = (d: Date) => (Math.floor(d.getTime() / 1000) + 11_644_473_600) * 1_000_000;

/** Chrome's History, one visit per site. With "Searches and pages" off a moment is its site. */
function chromeHistory(visits: { host: string; at: Date }[]): void {
  sqlite(
    join(home, 'Library', 'Application Support', 'Google', 'Chrome', 'Default', 'History'),
    [
      'create table urls (id integer primary key, url text, title text, visit_count integer, last_visit_time integer);',
      'create table visits (id integer primary key, url integer, visit_time integer, visit_duration integer);',
      ...visits.flatMap((v, i) => [
        `insert into urls (id, url, title) values (${i + 1}, 'https://${v.host}/', '${v.host}');`,
        `insert into visits (url, visit_time) values (${i + 1}, ${chromiumTime(v.at)});`
      ])
    ].join('\n')
  );
}

// ---------------------------------------------------------------------------
// What the old version left, and what the Day, the list and the study hold

/** The old `watch` setting: its switches and the cursors it had read to. */
function oldWatch(
  cursors: Record<string, number | string>,
  opts: { on?: boolean; pausedUntil?: string | null } = {}
) {
  return {
    on: opts.on ?? true,
    pausedUntil: opts.pausedUntil ?? null,
    aiSort: false,
    backfilled: Object.keys(cursors).length > 0,
    cursors,
    started: ago(30 * DAY).toISOString()
  };
}

type Old = {
  watch?: ReturnType<typeof oldWatch>;
  /** The old writing collector's message cursors. */
  writing?: { imessage?: number; whatsapp?: number };
  study?: boolean;
};

/** Seeds what the old version left, then runs the one-time reset as a first open does. */
async function update(old: Old): Promise<void> {
  const mem = await memory();
  await mem.setSetting('access', ACCESS);
  if (old.watch) await mem.setSetting('watch', old.watch);
  if (old.writing) await mem.setSetting('writing-state', { cursors: old.writing, files: {} });
  if (old.study) await mem.setSetting('writing-choice', { study: true });
  await applyOnce(mem.db);
}

/** Waits for the sweep `setWatch` starts without waiting for it. */
async function sweepStartedDone(): Promise<void> {
  const g = globalThis as { uuliWatch?: { running?: boolean } };
  while (g.uuliWatch?.running) await new Promise((r) => setTimeout(r, 5));
}

async function held() {
  const mem = await memory();
  const ids = async (sql: string) =>
    (await mem.db.query<{ id: string }>(sql)).rows.map((r) => r.id);
  return {
    messages: await ids(`select id from moments where source = 'messages' order by id`),
    visits: await ids(`select title as id from moments where source = 'browser' order by title`),
    keepers: await ids(`select id from keepers order by id`),
    writing: await ids(`select id from writing where source = 'messages' order by id`),
    logged: (await mem.events({ sources: ['messages'] })).map((e): string => e.id).sort()
  };
}

const logged = (...rows: number[]) => rows.map((r) => `messages:imessage:${r}`);
const moments = (...rows: number[]) => rows.map((r) => `imessage:${r}`);

// ---------------------------------------------------------------------------
// The states

type State = {
  name: string;
  old: Old | null;
  rows: Row[];
  visits?: { host: string; at: Date }[];
  /** What happens after the update; by default one sweep while watching. */
  then?: () => Promise<void>;
  expect: Partial<Awaited<ReturnType<typeof held>>> & { floors?: unknown };
};

const BELOW = [
  { row: 1, at: ago(5 * HOUR) },
  { row: 2, at: ago(3 * HOUR) },
  { row: 3, at: ago(2 * HOUR) }
];

async function resumeThenLater(action: 'resume' | 'on'): Promise<void> {
  await setWatch(action, undefined, { now: NOW });
  await sweepStartedDone();
  // After the resume: a new message and a new visit come in and are part of the day.
  addMessages([{ row: 6, at: ahead(2 * MINUTE) }]);
  await sweepNow({ now: ahead(5 * MINUTE) });
}

const STATES: State[] = [
  {
    name: 'a watcher never on, with no watch setting, reads a year of messages and two days of visits',
    old: {},
    rows: [
      { row: 1, at: ago(200 * DAY) },
      { row: 2, at: ago(3 * HOUR) }
    ],
    visits: [
      { host: 'old.example', at: ago(3 * DAY) },
      { host: 'recent.example', at: ago(DAY) }
    ],
    then: async () => {
      await setWatch('on', undefined, { now: NOW });
      await sweepStartedDone();
    },
    expect: {
      messages: moments(2),
      visits: ['recent.example'],
      logged: logged(1, 2),
      floors: null
    }
  },
  {
    name: 'a watcher saved with no cursors, and writing on, turns on as a first read and raises no floor',
    old: {
      watch: oldWatch({}, { on: false }),
      writing: { imessage: 1 },
      study: true
    },
    rows: [
      { row: 1, at: ago(200 * DAY) },
      { row: 2, at: ago(3 * HOUR) }
    ],
    visits: [{ host: 'recent.example', at: ago(DAY) }],
    then: async () => {
      await setWatch('on', undefined, { now: NOW });
      await sweepStartedDone();
    },
    expect: {
      messages: moments(2),
      visits: ['recent.example'],
      logged: logged(1, 2),
      floors: { writing: { messages: '{"imessage": 1}' } }
    }
  },
  {
    name: 'a breather that spans the update keeps everything before the resume out of the Day and the list',
    old: {
      watch: oldWatch(
        { imessage: 3, whatsapp: 0, alert: 0, browser: ago(4 * HOUR).toISOString() },
        { pausedUntil: '9999-12-31T00:00:00.000Z' }
      )
    },
    // Rows 4 and 5 and the visit came in during the breather, after the old cursors.
    rows: [...BELOW, { row: 4, at: ago(HOUR) }, { row: 5, at: ago(10 * MINUTE) }],
    visits: [
      { host: 'in-the-breather.example', at: ago(HOUR) },
      { host: 'after-the-resume.example', at: ahead(2 * MINUTE) }
    ],
    then: () => resumeThenLater('resume'),
    expect: {
      messages: moments(6),
      visits: ['after-the-resume.example'],
      logged: logged(1, 2, 3, 4, 5, 6)
    }
  },
  {
    name: 'an off spell that spans the update keeps everything before turning on out of the Day and the list',
    old: {
      watch: oldWatch(
        { imessage: 3, whatsapp: 0, alert: 0, browser: ago(4 * HOUR).toISOString() },
        { on: false }
      )
    },
    rows: [...BELOW, { row: 4, at: ago(HOUR) }, { row: 5, at: ago(10 * MINUTE) }],
    visits: [
      { host: 'while-off.example', at: ago(HOUR) },
      { host: 'after-the-resume.example', at: ahead(2 * MINUTE) }
    ],
    then: () => resumeThenLater('on'),
    expect: {
      messages: moments(6),
      visits: ['after-the-resume.example'],
      logged: logged(1, 2, 3, 4, 5, 6)
    }
  },
  {
    name: 'after the update and a first read, a breather gap is never logged',
    old: { watch: oldWatch({ imessage: 1, whatsapp: 0, alert: 0 }) },
    rows: [
      { row: 1, at: ago(3 * HOUR) },
      { row: 2, at: ago(2 * HOUR) }
    ],
    // Run on a clock in the recent past, so every message is dated before the real now.
    then: async () => {
      await sweepNow({ now: ago(90 * MINUTE) });
      await setWatch('pause', null, { now: ago(90 * MINUTE) });
      addMessages([{ row: 3, at: ago(HOUR) }]);
      await setWatch('resume', undefined, { now: ago(30 * MINUTE) });
      await sweepStartedDone();
      addMessages([{ row: 4, at: ago(20 * MINUTE) }]);
      await sweepNow({ now: NOW });
    },
    // The list is left out here: a second open ask from Robin joins the first, gap or not.
    expect: { messages: moments(2, 4), logged: logged(1, 2, 4) }
  },
  {
    name: 'a fresh install is unchanged and gets no floors',
    old: null,
    rows: [{ row: 1, at: ago(3 * HOUR) }],
    expect: { messages: moments(1), logged: logged(1), floors: null }
  }
];

// ---------------------------------------------------------------------------
// Every cursor the once step carries, one at a time

type Store = 'imessage' | 'whatsapp' | 'alert';

/** One row at or below the old cursor (row 1) and one above it (row 2), in one store. */
const GAP: Row[] = [
  { row: 1, at: ago(3 * HOUR) },
  { row: 2, at: ago(HOUR) }
];

const SEED: Record<Store, (rows: Row[]) => void> = {
  imessage: addMessages,
  whatsapp: whatsAppDb,
  alert: alertsDb
};

type Carried = {
  /** Where the old version kept it, and where the update carries it. */
  key: string;
  old: Old;
  floors: unknown;
  store?: { db: Store; rows: Row[] };
  visits?: { host: string; at: Date }[];
  then?: () => Promise<void>;
  expect: Partial<Awaited<ReturnType<typeof held>>>;
};

const watchMessages = (db: Store): Carried => ({
  key: `watch.cursors.${db} -> watch.messages`,
  old: { watch: oldWatch({ [db]: 1 }) },
  floors: { watch: { messages: `{"${db}": 1}` } },
  store: { db, rows: GAP },
  // The log is still filled a year back, for the rebuild; only the row above makes a moment.
  expect: {
    messages: [`${db}:2`],
    logged: [`messages:${db}:1`, `messages:${db}:2`]
  }
});

const writingMessages = (db: Store): Carried => ({
  key: `writing-state.cursors.${db} -> writing.messages`,
  old: { writing: { [db]: 1 }, study: true },
  floors: { writing: { messages: `{"${db}": 1}` } },
  store: { db, rows: GAP.map((r) => ({ ...r, fromMe: true })) },
  then: async () => void (await refreshCorpus()),
  expect: { writing: [`msg:${db}:2`], logged: [`messages:${db}:1`, `messages:${db}:2`] }
});

const BROWSER_CURSOR = ago(2 * HOUR).toISOString();

const CARRIED: Carried[] = [
  watchMessages('imessage'),
  watchMessages('whatsapp'),
  watchMessages('alert'),
  {
    key: 'watch.cursors.browser -> watch.browser.visits',
    old: { watch: oldWatch({ browser: BROWSER_CURSOR }) },
    floors: { watch: { 'browser.visits': BROWSER_CURSOR } },
    visits: [
      { host: 'below.example', at: ago(3 * HOUR) },
      { host: 'above.example', at: ago(HOUR) }
    ],
    expect: { visits: ['above.example'] }
  },
  writingMessages('imessage'),
  writingMessages('whatsapp')
];

for (const c of CARRIED) {
  test(`the update carries ${c.key}: a row at or below it stays out, one above is read`, async () => {
    const mem = await memory();
    chatDb();
    if (c.store) SEED[c.store.db](c.store.rows);
    if (c.visits) chromeHistory(c.visits);
    await update(c.old);
    const carried = await mem.getSetting(RESET_FLOORS);
    if (c.then) await c.then();
    else await sweepNow({ now: NOW });

    // What the readers did first, so a dropped key shows what reaches the Day, the list or the
    // study, then the value itself.
    const now = await held();
    for (const [key, want] of Object.entries(c.expect))
      assert.deepEqual(now[key as keyof typeof now], want, key);
    assert.deepEqual(carried, c.floors);
  });
}

for (const state of STATES) {
  test(`the update: ${state.name}`, async () => {
    const mem = await memory();
    chatDb();
    addMessages(state.rows);
    if (state.visits) chromeHistory(state.visits);
    if (state.old) await update(state.old);
    else {
      await applyOnce(mem.db);
      await mem.setSetting('access', ACCESS);
      await mem.setSetting('watch', { on: true, pausedUntil: null, aiSort: false });
    }
    if (state.then) await state.then();
    else await sweepNow({ now: NOW });

    const now = await held();
    const { floors, ...lists } = state.expect;
    for (const [key, want] of Object.entries(lists))
      assert.deepEqual(now[key as keyof typeof now], want, key);
    if (floors !== undefined) assert.deepEqual(await mem.getSetting(RESET_FLOORS), floors);
  });
}

test('turning the study off and on again drops the writing floor and studies the year again', async () => {
  chatDb();
  addMessages([
    { row: 1, at: ago(10 * DAY), fromMe: true },
    { row: 2, at: ago(DAY), fromMe: true }
  ]);
  await update({ writing: { imessage: 1 }, study: true });
  await refreshCorpus();
  assert.deepEqual((await held()).writing, ['msg:imessage:2']);

  await forgetState();
  await refreshCorpus();
  assert.deepEqual((await held()).writing, ['msg:imessage:1', 'msg:imessage:2']);
});
