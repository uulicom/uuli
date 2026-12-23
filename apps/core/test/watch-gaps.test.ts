// The watcher's sources say what they left unread and never move a cursor past it; the sweep
// keeps a deeper read off that was never said yes to, and a breather still reads new list items
// by the rules, never by the AI. Every site, file, message and item is invented.
import '../../../packages/platform/test/mac-fixtures.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { Missed, ReadContext, Source, UuliEvent } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';

const dir = useThrowawayHome('watch-gaps', { tmp: true });
process.env.UULI_SCAN_HOME = join(dir, 'home');

const { memory } = await import('@uuli/memory');
const { WHATSAPP_DB } = await import('@uuli/funnel');
const { messagesSource } = await import('#lib/server/sources/messages.ts');
const { readSource } = await import('#lib/server/sources/read.ts');
const { visitsSource } = await import('#lib/server/sources/visits.ts');
const { filesSourceWith } = await import('#lib/server/sources/files.ts');
const { agentsSource } = await import('#lib/server/sources/agents.ts');
const { readGaps } = await import('#lib/server/sources/gaps.ts');
const { sampleFrontOnce, setReads, sweepNow } = await import('#lib/server/watch/sweep.ts');
const { useCliRunner } = await import('#lib/server/ai/run.ts');
const { fakeCli } = await import('./fake-cli.ts');

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

let homes = 0;
function newHome(): string {
  const home = join(dir, `home-${++homes}`);
  mkdirSync(home, { recursive: true });
  return home;
}

/** A context as the core builds one, keeping each cursor and each part the source missed. */
function context(home: string, now: Date, over: Partial<ReadContext> = {}) {
  const cursors: string[] = [];
  const missed: Missed[] = [];
  const ctx: ReadContext = {
    home,
    folders: [],
    now,
    switches: {},
    cursor: (next) => void cursors.push(next),
    log: () => {},
    missed: (part, why) => void missed.push({ part, why }),
    ...over
  };
  return { ctx, cursors, missed };
}

async function readAll(source: Source, ctx: ReadContext, since?: string): Promise<UuliEvent[]> {
  const out: UuliEvent[] = [];
  for await (const e of source.read(ctx, since)) out.push(e);
  return out;
}

// ---------------------------------------------------------------------------
// Pages visited

const chromiumTime = (d: Date) => (d.getTime() + 11_644_473_600_000) * 1000;
/** The time a Chromium browser gives back for `d`: whole seconds. */
const chromeAt = (d: Date) => new Date(Math.floor(d.getTime() / 1000) * 1000).toISOString();

/** A Chromium History under `place` in `home`, one visit per time, each to its own page. */
function chromiumHistory(home: string, place: string, times: Date[]) {
  const profile = join(home, place, 'Default');
  mkdirSync(profile, { recursive: true });
  execFileSync('/usr/bin/sqlite3', [join(profile, 'History')], {
    input: [
      'create table urls (id integer primary key, url text, title text, visit_count integer, last_visit_time integer);',
      'create table visits (id integer primary key, url integer, visit_time integer, visit_duration integer);',
      'begin;',
      ...times.flatMap((at, i) => [
        `insert into urls (id, url, title) values (${i + 1}, 'https://example.com/page-${i + 1}', 'Page ${i + 1}');`,
        `insert into visits (url, visit_time) values (${i + 1}, ${chromiumTime(at)});`
      ]),
      'commit;'
    ].join('\n')
  });
}

const CHROME = join('Library', 'Application Support', 'Google', 'Chrome');
const EDGE = join('Library', 'Application Support', 'Microsoft Edge');

test('the empty read on resume cannot reopen a breather on the next browser sweep', async () => {
  const home = newHome();
  const resume = new Date(Math.floor(Date.now() / 1000) * 1000 - 180_000 + 500);
  const switches = { browser: true, searches: true };
  const first = context(home, resume, { switches });
  assert.deepEqual(await readAll(visitsSource, first.ctx, resume.toISOString()), []);
  // History may be flushed after the pause ends, even within the same second.
  chromiumHistory(
    home,
    EDGE,
    [-2600, -1, 0, 1, 2000].map((ms) => new Date(resume.getTime() + ms))
  );
  const next = context(home, new Date(resume.getTime() + 2 * MINUTE), { switches });
  const visits = await readAll(visitsSource, next.ctx, first.cursors[0]);
  assert.deepEqual(
    visits.map((v) => v.body.title),
    ['Page 4', 'Page 5']
  );
  assert.deepEqual(first.cursors, [resume.toISOString()]);
});

test('Safari respects the fractional second when a breather ends', async () => {
  const home = newHome();
  const safari = join(home, 'Library', 'Safari');
  mkdirSync(safari, { recursive: true });
  const resume = new Date('2026-01-01T12:00:00.500Z');
  const cut = (resume.getTime() - 978_307_200_000) / 1000;
  execFileSync('/usr/bin/sqlite3', [join(safari, 'History.db')], {
    input: `create table history_items (id integer primary key, url text);
      create table history_visits (id integer primary key, history_item integer, visit_time real, title text);
      insert into history_items values (1, 'https://example.org/');
      insert into history_visits values (1, 1, ${cut - 0.001}, 'Before'), (2, 1, ${cut}, 'At'), (3, 1, ${cut + 0.001}, 'After');`
  });
  const { ctx } = context(home, new Date(resume.getTime() + MINUTE), {
    switches: { browser: true, searches: true }
  });
  const visits = await readAll(visitsSource, ctx, resume.toISOString());
  assert.deepEqual(
    visits.map((v) => v.body.title),
    ['After']
  );
});

test("visits never move the cursor past a capped file's unread rows", async () => {
  const home = newHome();
  const now = new Date();
  const since = new Date(now.getTime() - 3 * HOUR);
  // Chrome holds more visits than one read takes; Edge has one newer than all of them.
  const chrome = Array.from(
    { length: 520 },
    (_, i) => new Date(since.getTime() + (i + 1) * 10_000)
  );
  chromiumHistory(home, CHROME, chrome);
  chromiumHistory(home, EDGE, [new Date(now.getTime() - 10 * MINUTE)]);
  const { ctx, cursors, missed } = context(home, now, { switches: { browser: true } });

  const events = await readAll(visitsSource, ctx, since.toISOString());
  assert.equal(events.length, 501, "Chrome's first 500 and Edge's one");
  assert.deepEqual(cursors, [chromeAt(chrome[499])]);
  assert.deepEqual(missed, [{ part: 'Google Chrome', why: 'cap' }]);
});

test('a history that cannot be queried keeps the visits cursor where it was', async () => {
  const home = newHome();
  const now = new Date();
  const since = new Date(now.getTime() - HOUR);
  chromiumHistory(home, EDGE, [new Date(now.getTime() - 10 * MINUTE)]);
  const chrome = join(home, CHROME, 'Default');
  mkdirSync(chrome, { recursive: true });
  writeFileSync(join(chrome, 'History'), 'not a database');
  const { ctx, cursors, missed } = context(home, now, { switches: { browser: true } });

  const events = await readAll(visitsSource, ctx, since.toISOString());
  assert.equal(events.length, 1, "Edge's visit is still read");
  assert.deepEqual(cursors, [since.toISOString()]);
  assert.deepEqual(missed, [{ part: 'Google Chrome', why: 'unreadable' }]);
});

test('a history Uuli is not allowed to open is a gap that holds the visits cursor back for no other browser', async () => {
  const home = newHome();
  const now = new Date();
  const since = new Date(now.getTime() - HOUR);
  const edge = new Date(now.getTime() - 10 * MINUTE);
  chromiumHistory(home, EDGE, [edge]);
  chromiumHistory(home, CHROME, [new Date(now.getTime() - 20 * MINUTE)]);
  const history = join(home, CHROME, 'Default', 'History');
  chmodSync(history, 0o000);
  const { ctx, cursors, missed } = context(home, now, { switches: { browser: true } });
  try {
    const events = await readAll(visitsSource, ctx, since.toISOString());
    assert.equal(events.length, 1, "Edge's visit is still read");
    assert.deepEqual(cursors, [chromeAt(edge)], "the cursor moves on to Edge's visit");
    assert.deepEqual(missed, [{ part: 'Google Chrome', why: 'denied' }]);
  } finally {
    chmodSync(history, 0o600);
  }
});

// ---------------------------------------------------------------------------
// Files changed and AI sessions

const ran = (ok: boolean, stdout: string) => ({
  ok,
  stdout,
  stderr: '',
  code: ok ? 0 : 1,
  timedOut: false
});

test('a folder Spotlight cannot answer for keeps the files cursor at since', async () => {
  const home = newHome();
  const docs = join(home, 'Documents');
  const desk = join(home, 'Desktop');
  const now = new Date();
  const since = new Date(now.getTime() - 2 * MINUTE).toISOString();
  const source = filesSourceWith(async (_file, args) =>
    args[1] === docs ? ran(false, '') : ran(true, join(desk, 'notes.md'))
  );
  const { ctx, cursors, missed } = context(home, now, { folders: [docs, desk] });

  const events = await readAll(source, ctx, since);
  assert.deepEqual(
    events.map((e) => e.body.name),
    ['notes.md']
  );
  assert.deepEqual(cursors, [since]);
  assert.deepEqual(missed, [{ part: docs, why: 'unreadable' }]);
});

test('a project folder that cannot be read keeps the sessions cursor where it was', async () => {
  const home = newHome();
  const projects = join(home, '.claude', 'projects');
  const shut = join(projects, '-Users-pat-code-orchard');
  mkdirSync(shut, { recursive: true });
  writeFileSync(join(shut, 'a.jsonl'), '{}\n');
  const now = new Date();
  const since = new Date(now.getTime() - HOUR).toISOString();
  execFileSync('/bin/chmod', ['000', shut]);
  try {
    const { ctx, cursors, missed } = context(home, now, { switches: { agents: true } });
    await readAll(agentsSource, ctx, since);
    assert.deepEqual(cursors, [since]);
    assert.deepEqual(missed, [{ part: shut, why: 'denied' }]);
  } finally {
    execFileSync('/bin/chmod', ['755', shut]);
  }
});

// ---------------------------------------------------------------------------
// The app in front

test('a failing app-in-front sample is stored as a gap in app time', async () => {
  await sampleFrontOnce(async () => {
    throw new Error('the window server did not answer');
  });
  const gap = (await readGaps()).find((g) => g.kind === 'apps');
  assert.deepEqual(gap?.missed, [{ part: 'the app in front', why: 'unreadable' }]);
});

// ---------------------------------------------------------------------------
// The sweep

test('turning Messages on for an access saved before the deeper reads existed leaves document text and searches off', async (t) => {
  const mem = await memory();
  await mem.setSetting('access', { sources: { apps: true }, folders: [] });
  await setReads({ messages: true });
  // Changing sources starts a sweep without awaiting it. A concurrent sweepNow would skip
  // the next test's breather work and return the same null as a completed breather.
  const watcher = globalThis as { uuliWatch?: { running?: boolean } };
  await t.waitFor(() => assert.ok(!watcher.uuliWatch?.running), { interval: 5, timeout: 10000 });
  const deep = (await mem.getSetting<{ deep: Record<string, boolean> }>('access'))?.deep;
  assert.equal(deep?.messages, true);
  assert.equal(deep?.documents, false);
  assert.equal(deep?.searches, false);
});

test('in a breather a new list item still gets the rules read, and no AI is asked', async () => {
  const mem = await memory();
  const now = new Date();
  await mem.setSetting('access', { sources: {}, folders: [], agent: { cli: 'claude' } });
  await mem.setSetting('watch', {
    on: true,
    pausedUntil: new Date(now.getTime() + HOUR).toISOString(),
    aiSort: true
  });
  await mem.db.query(
    `insert into keepers (id, kind, title, who, app, found, title_by) values
     ('k-breather', 'ask', 'Remember to book the ferry for Saturday', null, null, $1, 'you')`,
    [now.toISOString()]
  );
  const cli = fakeCli(() => ({ value: { items: [] } }));
  useCliRunner(cli.runner);
  try {
    assert.equal(await sweepNow({ now }), null, 'a breather notes nothing');
    const row = await mem.db.query<{ about: { by: string } | null }>(
      `select about from keepers where id = 'k-breather'`
    );
    assert.equal(row.rows[0].about?.by, 'rules');
    assert.equal(cli.runs.length, 0);
  } finally {
    useCliRunner(null);
    await mem.setSetting('watch', { on: false, pausedUntil: null, aiSort: false });
  }
});

// ---------------------------------------------------------------------------
// Messages numbered below the cursor but dated later

const appleSeconds = (d: Date) => Math.floor(d.getTime() / 1000) - 978_307_200;

test('a message numbered below the cursor but dated after the read reaches the log once its time comes', async () => {
  const mem = await memory();
  const home = newHome();
  process.env.UULI_SCAN_HOME = home;
  const first = new Date(Date.now() - 30 * DAY);
  // Rows numbered thread by thread: Sian's 1 and 2 are dated after Kat's 3, which is read first.
  const db = join(home, WHATSAPP_DB);
  mkdirSync(join(db, '..'), { recursive: true });
  execFileSync('/usr/bin/sqlite3', [db], {
    input: `create table ZWACHATSESSION (Z_PK integer primary key, ZCONTACTJID text, ZPARTNERNAME text, ZSESSIONTYPE integer);
create table ZWAGROUPMEMBER (Z_PK integer primary key, ZCONTACTNAME text);
create table ZWAMESSAGE (Z_PK integer primary key, ZMESSAGEDATE real, ZISFROMME integer, ZTEXT text, ZPUSHNAME text,
  ZCHATSESSION integer, ZGROUPMEMBER integer, ZMESSAGETYPE integer);
insert into ZWACHATSESSION values (1, '15550100100@s.whatsapp.net', 'Sian Invented', 0);
insert into ZWACHATSESSION values (2, '15550100200@s.whatsapp.net', 'Kat Invented', 0);
insert into ZWAMESSAGE values (1, ${appleSeconds(new Date(first.getTime() + 2 * DAY))}, 0, 'The ferry tickets are in the blue folder', null, 1, null, 0);
insert into ZWAMESSAGE values (2, ${appleSeconds(new Date(first.getTime() + 9 * DAY))}, 0, 'Bring the tickets on Saturday', null, 1, null, 0);
insert into ZWAMESSAGE values (3, ${appleSeconds(new Date(first.getTime() - DAY))}, 0, 'Lunch on the pier at one?', null, 2, null, 0);`
  });
  await mem.setSetting('access', {
    sources: { messages: true },
    folders: [],
    deep: { messages: true }
  });
  // By row: a message's text leaves the log once the processors pass it.
  const logged = async () => (await mem.events({ sources: ['messages'] })).map((e) => e.id);
  const KAT = 'messages:whatsapp:3';
  const TICKETS = 'messages:whatsapp:1';
  const SATURDAY = 'messages:whatsapp:2';

  const one = await readSource(messagesSource, { now: first, processors: [] });
  assert.deepEqual(await logged(), [KAT]);
  // Rows dated after the read are out of its window, not missed, so the read is whole.
  assert.equal(one.phase, 'done', 'two rows wait for their time');
  assert.deepEqual(one.missed, []);

  // A read again from a time, as a text reader asks for: a held row is not one the cursor passed.
  const second = new Date(first.getTime() + 3 * DAY);
  await readSource(messagesSource, {
    now: second,
    from: new Date(second.getTime() - DAY),
    processors: []
  });
  assert.deepEqual(await logged(), [KAT, TICKETS]);

  const last = await readSource(messagesSource, {
    now: new Date(first.getTime() + 10 * DAY),
    processors: []
  });
  assert.deepEqual(await logged(), [KAT, TICKETS, SATURDAY]);
  assert.equal(last.phase, 'done', 'nothing waits any more');
});

test('a message store that cannot be queried is a gap, and its cursor stays where it was', async () => {
  const home = newHome();
  const db = join(home, WHATSAPP_DB);
  mkdirSync(join(db, '..'), { recursive: true });
  writeFileSync(db, 'not a database');
  const { ctx, cursors, missed } = context(home, new Date(), { switches: { messages: true } });

  assert.deepEqual(await readAll(messagesSource, ctx, JSON.stringify({ whatsapp: 7 })), []);
  assert.deepEqual(cursors, [JSON.stringify({ whatsapp: 7 })]);
  assert.deepEqual(missed, [{ part: 'whatsapp', why: 'unreadable' }]);
});
