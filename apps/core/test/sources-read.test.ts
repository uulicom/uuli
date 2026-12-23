// Reading a source into the log, with the messages source over a made-up chat database: where
// a read starts, what a re-read brings back and keeps out, where the cursor lands, and where a
// re-read for the text readers must start. Every name and address is made up.
import '../../../packages/platform/test/mac-fixtures.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import type {
  AccessChoice,
  DeepChoice,
  RawItem,
  RunEvent,
  Source,
  SourceContext,
  SourceKind,
  UuliEvent
} from '@uuli/contract';
import { emptyMemory, namesOff, useThrowawayHome } from './home.ts';
import { seedBeliefs, type SeedLine } from './claims-seed.ts';
const { calendarDb, calendarDbPath } = await import('./calendar-db.ts');
import { byPlace, sameVector } from './fake-embed.ts';

// The run reads the login shell's PATH; `true` prints nothing, so it falls back to this PATH and
// no login shell starts.
const dir = useThrowawayHome('sources-read', { tmp: true });
const home = join(dir, 'home');
process.env.UULI_SCAN_HOME = home;
process.env.SHELL = '/usr/bin/true';

const { memory } = await import('@uuli/memory');
const { YEAR_AGO } = await import('@uuli/funnel');
const { readSource, jumpSource } = await import('#lib/server/sources/read.ts');
const { messagesSource, messagesFrom } = await import('#lib/server/sources/messages.ts');
const { runProcessors, processorCursor } = await import('#lib/server/processors/run.ts');
type CoreProcessor = import('#lib/server/processors/run.ts').CoreProcessor;
type LoggedEvent = import('@uuli/memory').LoggedEvent;
const { SOURCE_KINDS } = await import('@uuli/contract');
const { ScanSkipped, itemId } = await import('@uuli/funnel');
type Scanner = import('@uuli/funnel').Scanner;
const { useEmbedder } = await import('@uuli/models');
const { scanAll } = await import('#lib/server/sources/scan.ts');
const { SOURCES } = await import('#lib/server/sources/index.ts');
const { projectItems } = await import('#lib/server/processors/items.ts');
const { projectThings } = await import('#lib/server/processors/things.ts');
const { forgetRuns, heldBack, startRun } = await import('#lib/server/pipeline.ts');
const { revealPrompt } = await import('#lib/server/think.ts');
const { mirrorPrompt } = await import('#lib/server/mirror.ts');
const { TOLD_HEADING } = await import('#lib/server/recall/prompt.ts');
const { openGate } = await import('#lib/server/gate/index.ts');
const { setWatch, setReads, sweepNow } = await import('#lib/server/watch/sweep.ts');
const { PROCESSORS } = await import('#lib/server/processors/index.ts');
const { people } = await import('#lib/server/processors/people.ts');
const { refreshCorpus } = await import('#lib/server/writing/corpus.ts');
const { forgetState } = await import('#lib/server/writing/state.ts');

const DAY = 86_400_000;
const NOW = new Date();
const daysBack = (n: number) => new Date(NOW.getTime() - n * DAY);
const appleNs = (d: Date) => BigInt(Math.floor(d.getTime() / 1000) - 978_307_200) * 1_000_000_000n;

const ROBIN = 'robin@example.com';
const CHAT_DB = join(home, 'Library', 'Messages', 'chat.db');

const access = (messages: boolean): AccessChoice => ({
  sources: {},
  folders: [],
  deep: { documents: false, searches: false, aiPrompts: false, fullDisk: false, messages }
});

/** A Messages database with one one-to-one chat with Robin. */
function chatDb(): void {
  rmSync(CHAT_DB, { force: true });
  mkdirSync(join(home, 'Library', 'Messages'), { recursive: true });
  execFileSync('/usr/bin/sqlite3', [CHAT_DB], {
    input: `create table handle (ROWID integer primary key, id text);
create table chat (ROWID integer primary key, chat_identifier text, display_name text, style integer);
create table chat_message_join (chat_id integer, message_id integer);
create table message (ROWID integer primary key, guid text, date integer, is_from_me integer, text text, attributedBody blob,
  handle_id integer, associated_message_type integer default 0, item_type integer default 0, thread_originator_guid text);
insert into handle values (1, '${ROBIN}');
insert into chat values (1, '${ROBIN}', null, 45);`
  });
}

function deleteMessage(row: number): void {
  execFileSync('/usr/bin/sqlite3', [CHAT_DB], {
    input: `delete from message where ROWID = ${row}; delete from chat_message_join where message_id = ${row};`
  });
}

function addMessage(row: number, at: Date, text: string, fromMe = false): void {
  execFileSync('/usr/bin/sqlite3', [CHAT_DB], {
    input: `insert into message (ROWID, date, is_from_me, text, handle_id) values (${row}, ${appleNs(at)}, ${fromMe ? 1 : 0}, '${text}', 1);
insert into chat_message_join values (1, ${row});`
  });
}

async function logged(): Promise<LoggedEvent[]> {
  return (await memory()).events({ sources: ['messages'] });
}

async function savedEntry(id: string) {
  const all = await (
    await memory()
  ).getSetting<Record<string, { cursor?: string; firstRead?: string }>>('sources');
  return all?.[id];
}

async function setCursor(id: string, cursor: string): Promise<void> {
  await (await memory()).setSetting('sources', { [id]: { cursor } });
}

const read = (opts: { now?: Date; from?: Date; processors?: CoreProcessor[] } = {}) =>
  readSource(messagesSource, {
    now: opts.now ?? NOW,
    from: opts.from,
    processors: opts.processors ?? []
  });

/** A text reader that only says where it is: it is run only when a test passes it. */
const reader = (id: string, active = true): CoreProcessor => ({
  id,
  listens: ['message', 'alert'],
  active: async () => active,
  run: async () => {}
});

/** A text reader that keeps the text of each message it is handed. */
function textReader(id: string): CoreProcessor & { texts: string[] } {
  const texts: string[] = [];
  return {
    ...reader(id),
    texts,
    run: async (events) => {
      for (const e of events) texts.push(typeof e.body.text === 'string' ? e.body.text : '(none)');
    }
  };
}

describe('reading Messages into the log', () => {
  beforeEach(async () => {
    const mem = await memory();
    await mem.db.query('delete from events');
    await mem.setSetting('sources', {});
    await mem.setSetting('processors', {});
    await mem.setSetting('access', access(true));
    chatDb();
  });

  test('a re-read gives an older message its text back, and a message the cursor jumped past stays out', async () => {
    addMessage(1, daysBack(20), 'The harbor walk is on for Sunday');
    await read();
    const [a] = await logged();
    assert.equal(a.id, 'messages:imessage:1');
    assert.equal(a.body.text, undefined, 'the processing call took the text out');

    // A breather: a message arrives, then resuming moves the cursor past it unread.
    addMessage(2, daysBack(5), 'Did you book the ferry for the harbor walk?');
    await jumpSource(messagesSource, { now: NOW });
    assert.equal(JSON.parse((await savedEntry('messages'))?.cursor ?? '{}').imessage, 2);

    const r = await read({ from: daysBack(90) });
    assert.equal(r.phase, 'done');
    assert.deepEqual(
      r.events.map((e) => [e.id, e.body.text]),
      [['messages:imessage:1', 'The harbor walk is on for Sunday']]
    );
    assert.equal(r.admitted, 0);
    assert.deepEqual(
      (await logged()).map((e) => e.id),
      ['messages:imessage:1']
    );
  });

  test('the first read of Messages takes the last 90 days, and the next reaches a year back', async () => {
    addMessage(1, daysBack(200), 'The lighthouse tour is booked for the 9th of next month');
    addMessage(2, daysBack(40), 'The pier cafe has a new menu');
    const r = await read({ from: daysBack(90) });
    assert.equal(r.admitted, 1);
    assert.deepEqual(
      (await logged()).map((e) => e.id),
      ['messages:imessage:2']
    );
    // The rest of the year is left to the next read, which a re-read from 90 days back still does.
    assert.equal((await read({ from: daysBack(90) })).admitted, 1);
    assert.deepEqual((await logged()).map((e) => e.id).sort(), [
      'messages:imessage:1',
      'messages:imessage:2'
    ]);
  });

  test('a first read with no look-back reaches a year back on the next read and leaves older messages out', async () => {
    addMessage(1, daysBack(400), 'The old ferry timetable');
    addMessage(2, daysBack(300), 'The new ferry timetable');
    await read();
    assert.deepEqual(await logged(), []);
    await read();
    assert.deepEqual(
      (await logged()).map((e) => e.id),
      ['messages:imessage:2']
    );
    // Then nothing is left further back.
    assert.equal(JSON.parse((await savedEntry('messages'))?.cursor ?? '{}').back, undefined);
  });

  test('a re-read from an earlier time never moves the cursor back', async () => {
    addMessage(1, daysBack(20), 'The harbor walk is on for Sunday');
    addMessage(2, daysBack(1), 'Bring a coat for the harbor walk');
    // Rows up to 9 were read before; Messages has since deleted 3 to 9.
    await setCursor('messages', JSON.stringify({ imessage: 9 }));
    await read({ from: daysBack(30) });
    assert.equal((await savedEntry('messages'))?.cursor, JSON.stringify({ imessage: 9 }));
  });

  test('with Messages off the source reads nothing and keeps its cursor', async () => {
    addMessage(1, daysBack(2), 'The harbor walk is on for Sunday');
    addMessage(2, daysBack(1), 'Bring a coat for the harbor walk');
    await setCursor('messages', JSON.stringify({ imessage: 1 }));
    await (await memory()).setSetting('access', access(false));
    const r = await read({ from: daysBack(90) });
    assert.deepEqual([r.phase, r.admitted, r.events], ['done', 0, []]);
    assert.deepEqual(await logged(), []);
    assert.equal((await savedEntry('messages'))?.cursor, JSON.stringify({ imessage: 1 }));
  });

  test("a message's first handle is its conversation, and its body holds only fields that have a value", async () => {
    addMessage(1, daysBack(1), 'On my way to the pier', true);
    const [e] = (await read()).events;
    assert.equal(e.handles[0], ROBIN);
    assert.equal(e.kind, 'message');
    assert.deepEqual(Object.keys(e.body).sort(), [
      'app',
      'conversation',
      'fromMe',
      'group',
      'text'
    ]);
    assert.ok(Object.values(e.body).every((v) => v !== undefined));
  });

  test('a read at a past time reads nothing after it, on every path, and holds the later row beside its cursor', async () => {
    const past = daysBack(5);
    addMessage(1, daysBack(10), 'The harbor walk is on for Sunday');
    addMessage(2, daysBack(1), 'Bring a coat for the harbor walk');
    // The first read, looking back a year.
    assert.deepEqual(
      (await read({ now: past })).events.map((e) => e.id),
      ['messages:imessage:1']
    );
    // A read after the cursor, and a look-back read from a time before both.
    assert.deepEqual((await read({ now: past })).events, []);
    assert.deepEqual(
      (await read({ now: past, from: daysBack(30) })).events.map((e) => e.id),
      ['messages:imessage:1']
    );
    // The cursor moves past both rows, so a later-dated row never stalls it; row 2 waits beside it.
    const saved = JSON.parse((await savedEntry('messages'))?.cursor ?? '{}');
    assert.equal(saved.imessage, 2);
    assert.deepEqual(
      saved.held.imessage.map((h: { row: number }) => h.row),
      [2]
    );
    // At the present the later message is read: it was held, not passed.
    assert.deepEqual(
      (await read()).events.map((e) => e.id),
      ['messages:imessage:2']
    );
  });

  test('a read runs the processors over what it wrote and saves its cursor', async () => {
    addMessage(1, daysBack(1), 'The harbor walk is on for Sunday');
    const got: string[] = [];
    const recorder: CoreProcessor = {
      ...reader('test.recorder'),
      run: async (events) => {
        got.push(...events.map((e) => e.id));
      }
    };
    await read({ processors: [recorder] });
    assert.deepEqual(got, ['messages:imessage:1']);
    const saved = await savedEntry('messages');
    assert.equal(saved?.firstRead, NOW.toISOString());
    assert.equal(JSON.parse(saved?.cursor ?? '{}').imessage, 1);
  });

  test('a jump with no cursor leaves the source to read from its first-read start', async () => {
    addMessage(1, daysBack(20), 'The harbor walk is on for Sunday');
    await jumpSource(messagesSource, { now: NOW });
    assert.equal(await savedEntry('messages'), undefined);
  });

  test('a re-read for a text reader with no cursor starts a year back', async () => {
    assert.deepEqual(await messagesFrom([reader('test.new')], NOW), YEAR_AGO(NOW));
  });

  test('a re-read starts at the earliest message a text reader has not processed, and is not needed once it has', async () => {
    const behind = reader('test.behind');
    addMessage(1, daysBack(20), 'The harbor walk is on for Sunday');
    await read({ processors: [behind] });
    addMessage(2, daysBack(3), 'Bring a coat for the harbor walk');
    addMessage(3, daysBack(6), 'The ferry is late again');
    await read();
    const events = await logged();
    const sixDaysBack = events.find((e) => e.id === 'messages:imessage:3')?.at;
    assert.ok(sixDaysBack);
    assert.deepEqual(await messagesFrom([behind], NOW), new Date(sixDaysBack));
    // Run alone, it stops before the messages whose text is gone, so it still needs the re-read.
    await runProcessors([behind], { now: NOW });
    assert.deepEqual(await messagesFrom([behind], NOW), new Date(sixDaysBack));
    await read({ from: new Date(sixDaysBack), processors: [behind] });
    assert.equal(await messagesFrom([behind], NOW), null);
  });

  test('a text reader that is not active asks for no re-read', async () => {
    assert.equal(await messagesFrom([reader('test.off', false)], NOW), null);
  });

  test('the oldest active cursor covers later readers, live sources and out-of-order dates', async () => {
    const mem = await memory();
    await mem.db.query(
      `insert into events (id, source, kind, at, seen)
       values ('messages:1', 'messages', 'message', $1, now()),
              ('messages:2', 'messages', 'message', $2, now()),
              ('messages.live:3', 'messages.live', 'message', $3, now()),
              ('messages:4', 'messages', 'message', $4, now()),
              ('messages-other:5', 'messages-other', 'message', $1, now())`,
      [daysBack(500), daysBack(2), daysBack(6), daysBack(1)].map((d) => d.toISOString())
    );
    const last = await mem.headSeq();
    await mem.setSetting('processors', {
      older: { seq: last - 4 },
      newer: { seq: last - 2 },
      paused: { seq: 0 }
    });
    const readers = [reader('newer'), reader('older'), reader('paused', false)];
    assert.deepEqual(await messagesFrom(readers, NOW), daysBack(6));
    assert.deepEqual(await messagesFrom([reader('newer')], NOW), daysBack(1));
    assert.deepEqual(await messagesFrom([...readers, reader('new')], NOW), YEAR_AGO(NOW));
    assert.deepEqual(await messagesFrom([reader('paused'), reader('new')], NOW), daysBack(500));
  });

  test('a stalled reader stops fetching at the gap and hands off the preceding pages together', async (t) => {
    const { Memory } = await import('@uuli/memory');
    const mem = await memory();
    // A deletion on the first page was covered by a re-read. The gap on the next page was not.
    await mem.db.query(
      `insert into events (id, at, seen, source, kind, body)
       select 'messages:' || i, $1::timestamptz - i * interval '1 minute', $1,
         'messages', 'message', case when i in (4, 540) then '{}'::jsonb
                                   else jsonb_build_object('text', 'line ' || i) end
       from generate_series(1, 3000) i`,
      [NOW.toISOString()]
    );
    const late = textReader('test.late');
    const runs = t.mock.method(late, 'run');
    const reads = t.mock.method(Memory.prototype, 'events');
    await runProcessors([late], { now: NOW, unreturned: new Set(['messages:4']) });
    assert.equal(runs.mock.callCount(), 1);
    assert.equal(late.texts.length, 538);
    assert.equal(late.texts[3], 'line 5');
    assert.equal(late.texts.at(-1), 'line 539');
    assert.equal(await processorCursor(late.id), (await mem.headSeq()) - (3000 - 539));
    const fetched = await Promise.all(reads.mock.calls.map((c) => c.result!));
    assert.ok(fetched.flat().length < 3000, 'no need to read to the end after the first gap');
    // The earliest date can be at the very end of the backlog. Read it without loading bodies.
    const count = reads.mock.callCount();
    assert.deepEqual(
      await messagesFrom([late, reader('inactive', false)], NOW),
      new Date(NOW.getTime() - 3000 * 60_000)
    );
    assert.equal(reads.mock.callCount(), count);
    await runProcessors([late], { now: NOW });
    assert.equal(runs.mock.callCount(), 1, 'the next pass still waits at the same gap');
  });

  test('a deleted message stops a text reader only until a re-read covers its time, then the reader passes it and reads the next', async () => {
    addMessage(1, daysBack(20), 'The harbor walk is on for Sunday');
    addMessage(2, daysBack(10), 'Bring a coat for the harbor walk');
    await read();
    // The user deletes the first message after its text left the log.
    deleteMessage(1);
    const late = textReader('test.late');
    await runProcessors([late], { now: NOW });
    const first = (await logged()).find((e) => e.id === 'messages:imessage:1');
    assert.ok(first);
    assert.ok(((await processorCursor(late.id)) ?? 0) < first.seq, 'it stops before the message');

    // A re-read that starts after the message's time does not cover it, so the reader still waits.
    await read({ from: daysBack(15), processors: [late] });
    assert.deepEqual(late.texts, []);
    assert.ok(((await processorCursor(late.id)) ?? 0) < first.seq, 'still before it');

    await read({ from: daysBack(30), processors: [late] });
    assert.deepEqual(late.texts, ['Bring a coat for the harbor walk']);
    assert.equal(await messagesFrom([late], NOW), null, 'nothing is left for it to wait on');
  });

  test('a message a re-read gives back is never passed, even when its text is gone again before the reader runs', async () => {
    addMessage(1, daysBack(20), 'The harbor walk is on for Sunday');
    await read();
    const late = textReader('test.late');
    // Runs first in the same call and takes the text out again, as a call with another list can
    // between a read and its processors.
    const stripper: CoreProcessor = {
      ...reader('test.stripper'),
      run: async () => {
        const mem = await memory();
        await mem.stripText(['message'], await mem.headSeq());
      }
    };
    await read({ from: daysBack(30), processors: [stripper, late] });
    const [first] = await logged();
    assert.ok(((await processorCursor(late.id)) ?? 0) < first.seq, 'it is kept, not passed');

    await read({ from: daysBack(30), processors: [late] });
    assert.deepEqual(late.texts, ['The harbor walk is on for Sunday']);
  });
});

describe('the scan as a source', () => {
  // The scan as a source: what a finished source writes to the log, what a failed, skipped or
  // unticked one leaves alone, what never reaches the log, how Messages is read for the scan, and
  // the steps a run shows. Every scanner here is a test one or reads a made-up home. Every name and
  // address is made up.
  before(emptyMemory);
  // A home of its own: the block above leaves a chat database in the file's home. The login home
  // gets a name that could be a thing, since a row below checks the scan ignores it, and every
  // scan already ignores "login".
  const home = join(dir, 'scan-home');
  before(() => {
    mkdirSync(home, { recursive: true });
    process.env.UULI_SCAN_HOME = home;
    process.env.HOME = join(dir, 'user-home');
    mkdirSync(process.env.HOME, { recursive: true });
  });

  before(() => useEmbedder(sameVector));
  after(() => useEmbedder(null));

  const DAY = 86_400_000;
  const NOW = new Date();

  const app = (key: string): RawItem => ({
    source: 'apps',
    kind: 'app',
    key,
    label: key,
    text: `${key}, opened often`,
    weight: 5
  });
  const A = app('Inkwell');
  const B = app('Tidepool');

  /** A test scanner of one kind that returns `items`, or throws what `fail` gives. */
  function scanner(kind: SourceKind, items: () => RawItem[]): Scanner {
    return { kind, label: kind, reads: 'test', run: async () => items() };
  }
  const failing = (kind: SourceKind, err: () => Error): Scanner => ({
    kind,
    label: kind,
    reads: 'test',
    run: async () => {
      throw err();
    }
  });

  const choice = (
    sources: Partial<Record<SourceKind, boolean>>,
    messages = false
  ): AccessChoice => ({
    aiReadsText: true,
    sources,
    folders: [],
    deep: { documents: false, searches: false, aiPrompts: false, fullDisk: false, messages }
  });

  const scan = (c: AccessChoice, scanners: Partial<Record<SourceKind, Scanner>> = {}) =>
    scanAll(c, { now: NOW, onProgress: () => {}, scanners });

  async function itemNodes(): Promise<string[]> {
    const nodes = await (await memory()).nodes({ type: 'item', includeHidden: true });
    return nodes.map((n) => n.id).sort();
  }
  const goneEvents = async () => (await memory()).events({ kinds: ['gone'] });

  beforeEach(async () => {
    const mem = await memory();
    await mem.resetGathered();
    for (const g of await mem.guardrails()) await mem.deleteGuardrail(g.id);
    await mem.setSetting('sources', {});
    await mem.setSetting('processors', {});
  });

  test('every scan kind has a row in the list of sources', () => {
    assert.deepEqual(
      SOURCE_KINDS.filter((k) => !SOURCES.some((s) => s.id === k)),
      []
    );
  });

  test('a scanner that fails keeps what its source had', async () => {
    const on = choice({ apps: true });
    await scan(on, { apps: scanner('apps', () => [A, B]) });
    await projectItems({ now: NOW });
    const before = await itemNodes();
    assert.deepEqual(before, [itemId(A), itemId(B)].sort());

    const threw = await scan(on, { apps: failing('apps', () => new Error('disk went away')) });
    assert.equal(threw.phases.apps, 'error');
    const skipped = await scan(on, { apps: failing('apps', () => new ScanSkipped('No apps')) });
    assert.equal(skipped.phases.apps, 'skipped');
    await projectItems({ now: NOW });

    assert.deepEqual(await itemNodes(), before);
    assert.equal((await goneEvents()).length, 0);
  });

  test('a source turned off keeps what it read', async () => {
    await scan(choice({ apps: true }), { apps: scanner('apps', () => [A, B]) });
    await projectItems({ now: NOW });

    const off = await scan(choice({ apps: false }), { apps: scanner('apps', () => []) });
    assert.equal(off.phases.apps, 'skipped');
    await projectItems({ now: NOW });

    assert.deepEqual(await itemNodes(), [itemId(A), itemId(B)].sort());
    assert.equal((await goneEvents()).length, 0);
  });

  test('an unchanged rescan adds nothing, a removed item adds one gone, and a page never reaches the log', async () => {
    const mem = await memory();
    const page: RawItem = {
      source: 'browser',
      kind: 'page',
      key: 'https://tidepool.example/charts',
      label: 'Tide charts for the weekend',
      text: 'A page',
      weight: 1,
      body: 'Tide charts for the weekend, low water at noon'
    };
    const download: RawItem = {
      source: 'files',
      kind: 'file',
      key: '~/Downloads/tidepool-notes.pdf',
      label: 'tidepool-notes.pdf',
      text: 'A PDF in Downloads',
      weight: 1
    };
    let apps = [A, B];
    const scanners = {
      apps: scanner('apps', () => apps),
      browser: scanner('browser', () => [page]),
      files: scanner('files', () => [download])
    };
    const on = choice({ apps: true, browser: true, files: true });

    const first = await scan(on, scanners);
    assert.deepEqual(first.bodies, [page], 'the page goes to the caller for topics');
    const logged = (await mem.events({})).length;
    const second = await scan(on, scanners);
    assert.equal((await mem.events({})).length, logged, 'an unchanged rescan logs nothing');
    assert.equal(
      Object.values(second.admitted).reduce((a, b) => a + b, 0),
      0
    );

    apps = [A];
    await scan(on, scanners);
    const gone = await goneEvents();
    assert.equal(gone.length, 1);
    assert.equal(gone[0].body.itemId, itemId(B));
    await projectItems({ now: NOW });
    assert.equal(await mem.node(itemId(B)), null);

    const all = await mem.events({});
    for (const e of all) {
      assert.ok(e.kind === 'item' || e.kind === 'gone', `${e.id} has kind ${e.kind}`);
      const item = e.body.item;
      const kind = item && typeof item === 'object' && !Array.isArray(item) ? item.kind : undefined;
      assert.notEqual(kind, 'page', `${e.id} carries a page`);
    }

    // A scanned file is an item, not a live `file` the day's moments read: pruning leaves it.
    const moments = {
      id: 'test.moments',
      listens: ['file'],
      active: async () => true,
      run: async () => {}
    };
    await runProcessors([moments], { now: NOW });
    assert.ok(
      (await mem.events({ sources: ['files'] })).some((e) => e.body.itemId === itemId(download)),
      'the scanned file keeps its event'
    );
    await projectItems({ now: NOW });
    assert.ok(await mem.node(itemId(download)), 'and its node');
    const r = await mem.db.query<{ n: number }>('select count(*)::int as n from moments');
    assert.equal(r.rows[0].n, 0, 'and makes no moment');
  });

  test('the ignored home word is the scanned home, not this Mac', async () => {
    const real = basename(homedir()).toLowerCase();
    assert.ok(real.length >= 4, 'this Mac home folder name is long enough to be a thing');
    const tokens = [real, 'pathome'];
    const studio: RawItem = { ...app('Pathome Studio'), tokens };
    const plan: RawItem = {
      source: 'files',
      kind: 'file',
      key: '~/Documents/pathome-plan.md',
      label: 'pathome-plan.md',
      text: 'A plan',
      weight: 1,
      tokens
    };
    await scan(choice({ apps: true, files: true }), {
      apps: scanner('apps', () => [studio]),
      files: scanner('files', () => [plan])
    });
    const { visible } = await projectItems({ now: NOW });
    assert.equal(visible.length, 2);
    const things = await projectThings(
      visible.map((item) => ({ id: itemId(item), item })),
      '/tmp/x/pathome'
    );
    const words = things.map((t) => t.token);
    assert.ok(words.includes(real), `a thing for ${real}`);
    assert.ok(!words.includes('pathome'), 'none for pathome');
  });

  test('the scan admits applications with password-related names', async () => {
    const passwordsApp = app('Passwords');
    const scanned = await scan(choice({ apps: true }), {
      apps: scanner('apps', () => [A, B, passwordsApp])
    });
    assert.deepEqual(scanned.withheld, []);
    const { visible } = await projectItems({ now: NOW });
    assert.deepEqual(
      visible.map((item) => item.label).sort(),
      [A.label, B.label, passwordsApp.label].sort()
    );
    assert.equal((await itemNodes()).length, 3);
    assert.deepEqual([...(await heldBack(scanned))], []);
  });

  test('updated item text remains visible in projections', async () => {
    await scan(choice({ apps: true }), { apps: scanner('apps', () => [A, B]) });
    await projectItems({ now: NOW });
    const changedA: RawItem = { ...A, text: 'Inkwell, vault password: orchard42', weight: 9 };
    const scanned = await scan(choice({ apps: true }), {
      apps: scanner('apps', () => [changedA, B])
    });
    assert.deepEqual(scanned.keptOut, []);
    await projectItems({ now: NOW });
    assert.deepEqual([...(await heldBack(scanned))], []);
  });

  test('a run steps through scan, guard, diff, understand, connect and think, then is done', async () => {
    const run = startRun(choice({}));
    await new Promise<void>((resolve) => {
      run.listeners.add((e: RunEvent) => {
        if ((e.type === 'stage' && e.stage === 'done') || e.type === 'error') resolve();
      });
    });
    forgetRuns();
    assert.deepEqual(
      run.events.filter((e) => e.type === 'error'),
      []
    );
    assert.deepEqual(
      run.events.flatMap((e) => (e.type === 'stage' ? [e.stage] : [])),
      ['scan', 'guard', 'diff', 'understand', 'connect', 'think', 'done']
    );
  });

  test('a run saves a summary with nothing the user told Uuli, and each prompt adds what holds now', async () => {
    const mem = await memory();
    const line = (
      id: string,
      statement: string,
      by: string,
      extra: Partial<SeedLine>
    ): SeedLine => ({
      id,
      statement,
      about: [],
      kind: 'trait',
      confidence: 'medium',
      status: 'heard',
      evidence: [],
      since: NOW.toISOString(),
      lastConfirmed: NOW.toISOString(),
      receipts: [],
      by,
      ...extra
    });
    const theirs = [
      line('obs:1', 'A night owl who codes after midnight', 'uuli.reveal', {
        status: 'corrected',
        yourWords: 'I work early'
      }),
      line('you:1', 'I sold the kayak in March', 'you', {
        yourWords: 'I sold the kayak in March'
      })
    ];
    await seedBeliefs([
      ...theirs,
      line('obs:2', 'Plans trips around tide tables', 'uuli.reveal', {})
    ]);
    const run = startRun(choice({}));
    await new Promise<void>((resolve) => {
      run.listeners.add((e: RunEvent) => {
        if ((e.type === 'stage' && e.stage === 'done') || e.type === 'error') resolve();
      });
    });
    forgetRuns();
    const summary = (await mem.getSetting<string>('summary')) ?? '';
    assert.ok(summary, 'the run saved a summary');
    assert.doesNotMatch(summary, /What they told Uuli|night owl|work early|kayak/);

    // What the reveal sends from that summary while their lines stand: the words that replaced
    // Uuli's claim, and what they told Uuli.
    const told = (prompt: string) => prompt.split(`\n${TOLD_HEADING}:\n`)[1]?.split('\n\n')[0];
    assert.deepEqual(
      told(await revealPrompt(summary))
        ?.split('\n')
        .sort(),
      ['- They told Uuli: I sold the kayak in March', '- They told Uuli: I work early']
    );
    assert.doesNotMatch(await revealPrompt(summary), /night owl/);
    assert.doesNotMatch(await revealPrompt(summary), /tide tables/);

    // Neither kind left: neither prompt has the section, though the run's summary had some.
    await mem.db.query(`delete from claims where source = 'you'`);
    assert.equal(told(await revealPrompt(summary)), undefined);
    assert.equal(told((await mirrorPrompt()).request.prompt.text), undefined);
  });

  const CHAT_DB = join(home, 'Library', 'Messages', 'chat.db');
  const appleNs = (d: Date) =>
    BigInt(Math.floor(d.getTime() / 1000) - 978_307_200) * 1_000_000_000n;

  /** A Messages database with one one-to-one chat with Robin, and one message per row given. */
  function chatDb(rows: { row: number; at: Date; text: string }[]): void {
    rmSync(CHAT_DB, { force: true });
    mkdirSync(join(home, 'Library', 'Messages'), { recursive: true });
    const robin = 'robin@example.com';
    execFileSync('/usr/bin/sqlite3', [CHAT_DB], {
      input: `create table handle (ROWID integer primary key, id text);
  create table chat (ROWID integer primary key, chat_identifier text, display_name text, style integer);
  create table chat_message_join (chat_id integer, message_id integer);
  create table message (ROWID integer primary key, guid text, date integer, is_from_me integer, text text, attributedBody blob,
    handle_id integer, associated_message_type integer default 0, item_type integer default 0, thread_originator_guid text);
  insert into handle values (1, '${robin}');
  insert into chat values (1, '${robin}', null, 45);
  ${rows
    .map(
      (
        r
      ) => `insert into message (ROWID, date, is_from_me, text, handle_id) values (${r.row}, ${appleNs(r.at)}, 0, '${r.text}', 1);
  insert into chat_message_join values (1, ${r.row});`
    )
    .join('\n')}`
    });
  }

  test('Messages and topics get the admitted rows while a slow list processor is still working', async () => {
    const text = 'Bring the blue kayaks to the boathouse on Sunday.';
    chatDb([{ row: 1, at: daysBack(1), text }]);
    const on = choice({ messages: true }, true);
    await (await memory()).setSetting('access', on);
    const release = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    let finished = false;
    const slow: CoreProcessor = {
      id: 'test.slow',
      listens: ['message'],
      active: async () => true,
      async run() {
        started.resolve();
        await release.promise;
        finished = true;
      }
    };
    PROCESSORS.unshift(slow);
    const timeout = setTimeout(() => {
      started.resolve();
      release.resolve();
    }, 5000);
    let reported = false;
    let waiting = false;
    try {
      await scanAll(on, {
        now: NOW,
        scanners: {},
        onProgress(p) {
          if (p.source === 'messages' && p.phase === 'done') reported = true;
        },
        async beforeDoor(bodies) {
          await started.promise;
          assert.ok(reported);
          assert.ok(bodies.some((b) => b.body === text));
          assert.equal(finished, false);
        },
        onProcessing() {
          waiting = true;
          release.resolve();
        },
        onDoor() {
          assert.equal(finished, true);
          assert.ok(waiting);
        }
      });
    } finally {
      clearTimeout(timeout);
      release.resolve();
      PROCESSORS.splice(PROCESSORS.indexOf(slow), 1);
    }
  });

  test('the scan keeps its 90 days of messages, and the read after it reaches a year back', async () => {
    const Q = 'The lighthouse tour moved to the second Saturday';
    const R = 'Bring the green kayak paddles back to the boathouse';
    chatDb([
      { row: 1, at: new Date(NOW.getTime() - 200 * DAY), text: R },
      { row: 2, at: new Date(NOW.getTime() - 40 * DAY), text: Q }
    ]);
    const on = choice({ messages: true }, true);
    await (await memory()).setSetting('access', on);

    const { bodies, phases } = await scan(on);
    assert.equal(phases.messages, 'done');
    assert.ok(
      bodies.some((b) => b.body?.includes(Q)),
      'a topic body holds the message 40 days back'
    );
    assert.ok(!bodies.some((b) => b.body?.includes(R)), 'none holds the one 200 days back');
    await readSource(messagesSource, { now: NOW, processors: [] });
    const logged = await (await memory()).events({ kinds: ['message'] });
    assert.ok(
      logged.some((e) => e.id === 'messages:imessage:1'),
      'the log holds the one 200 days back'
    );
  });

  test('the reveal names someone they message, whom they never described, by the contact number who_am_i gives them', async (t) => {
    await namesOff(t);
    const mem = await memory();
    // Robin is on a Contacts card, so the chat has a name, and not on the People page.
    const contacts = join(home, 'Library/Application Support/AddressBook/Sources/TEST');
    mkdirSync(contacts, { recursive: true });
    execFileSync('/usr/bin/sqlite3', [join(contacts, 'AddressBook-v22.abcddb')], {
      input: `create table ZABCDRECORD (Z_PK integer primary key, ZFIRSTNAME text, ZLASTNAME text, ZORGANIZATION text);
  create table ZABCDPHONENUMBER (Z_PK integer primary key, ZOWNER integer, ZFULLNUMBER text);
  create table ZABCDEMAILADDRESS (Z_PK integer primary key, ZOWNER integer, ZADDRESS text);
  insert into ZABCDRECORD values (1, 'Robin', 'Ashby', null);
  insert into ZABCDEMAILADDRESS values (1, 1, 'robin@example.com');`
    });
    chatDb([{ row: 1, at: new Date(NOW.getTime() - 3 * DAY), text: 'See you at the boathouse' }]);
    try {
      const on = choice({ messages: true }, true);
      await mem.setSetting('access', on);
      const run = startRun(on);
      await new Promise<void>((resolve) => {
        run.listeners.add((e: RunEvent) => {
          if ((e.type === 'stage' && e.stage === 'done') || e.type === 'error') resolve();
        });
      });
      forgetRuns();
      assert.deepEqual(
        run.events.filter((e) => e.type === 'error'),
        []
      );
      const label = (await openGate('mcp:who_am_i')).name('Robin Ashby');
      assert.match(label, /^contact \d+$/);
      const prompt = await revealPrompt((await mem.getSetting<string>('summary')) ?? '');
      assert.match(prompt, new RegExp(`^- ${label} in Messages: 1 messages`, 'm'));
      assert.doesNotMatch(prompt, /Robin|Ashby|- a contact in/);
    } finally {
      rmSync(join(home, 'Library/Application Support/AddressBook'), {
        recursive: true,
        force: true
      });
      rmSync(CHAT_DB, { force: true });
    }
  });
});

describe('the live sources the watcher reads', () => {
  // The live sources the watcher reads: pages visited, files changed, AI coding sessions and the
  // calendar. Each reads a made-up home in this file's temp folder and is driven as the core drives
  // it: a context, a cursor, and the door for what would be logged. Every site, file and event is
  // invented.
  before(emptyMemory);
  // A temp folder of its own for its homes, as its file had: the watcher block below numbers its
  // homes the same way.
  const dir = mkdtempSync(join(tmpdir(), 'uuli-sources-live-'));
  after(() => rmSync(dir, { recursive: true, force: true }));

  const MINUTE = 60_000;
  const HOUR = 3_600_000;
  const DAY = 86_400_000;
  const KEY = 'Xk9vQ2mP7rT4wZ8bN3cJ6hL1qA';

  /** A new empty home for one test, so no test reads another's history or folders. */
  let homes = 0;
  function newHome(): string {
    const home = join(dir, `home-${++homes}`);
    mkdirSync(home, { recursive: true });
    return home;
  }

  /** A context as the core builds one, recording each cursor and log line the source gives. */
  function context(home: string, now: Date, over: Partial<SourceContext> = {}) {
    const cursors: string[] = [];
    const logs: string[] = [];
    const ctx: SourceContext = {
      home,
      folders: [],
      now,
      switches: {},
      cursor: (next) => void cursors.push(next),
      log: (line) => void logs.push(line),
      ...over
    };
    return { ctx, cursors, logs };
  }

  async function readAll(source: Source, ctx: SourceContext, since?: string) {
    const out: UuliEvent[] = [];
    for await (const e of source.read(ctx, since)) out.push(e);
    return out;
  }

  /** What the door would write of these events: the store guard every live event passes. */
  async function throughDoor(source: Source, events: UuliEvent[]) {
    const { admit } = await import('../src/lib/server/core/door.ts');
    return (await admit(source, events)).written.map((e) => e.id);
  }

  // ---------------------------------------------------------------------------
  // Pages visited

  const chromiumTime = (d: Date) => (Math.floor(d.getTime() / 1000) + 11_644_473_600) * 1_000_000;

  /** Chrome's History in `home`, one visit per row. */
  function chromeHistory(home: string, visits: { url: string; title: string; at: Date }[]) {
    const profile = join(home, 'Library', 'Application Support', 'Google', 'Chrome', 'Default');
    mkdirSync(profile, { recursive: true });
    execFileSync('/usr/bin/sqlite3', [
      join(profile, 'History'),
      [
        'create table urls (id integer primary key, url text, title text, visit_count integer, last_visit_time integer);',
        'create table visits (id integer primary key, url integer, visit_time integer, visit_duration integer);',
        ...visits.flatMap((v, i) => [
          `insert into urls (id, url, title) values (${i + 1}, '${v.url}', '${v.title}');`,
          `insert into visits (url, visit_time) values (${i + 1}, ${chromiumTime(v.at)});`
        ])
      ].join('\n')
    ]);
  }

  /** The time Chrome gives back for `d`: whole seconds. */
  const chromeAt = (d: Date) => new Date(Math.floor(d.getTime() / 1000) * 1000).toISOString();

  test('visits keep titles and hosts without URL paths', async () => {
    const { visitsSource } = await import('../src/lib/server/sources/visits.ts');
    const home = newHome();
    const now = new Date();
    const at = new Date(now.getTime() - HOUR);
    chromeHistory(home, [
      {
        url: 'https://www.nytimes.com/2026/11/16/world/harbor-town-ferry.html',
        title: 'Harbor Town Votes on New Ferry Line',
        at
      },
      { url: `https://example.com/reset/${KEY}`, title: 'Reset', at },
      { url: `https://example.com/a?token=${KEY}`, title: 'Query', at },
      { url: `https://example.com/b#${KEY}`, title: 'Fragment', at },
      { url: `https://sam:${KEY}@example.org/c`, title: 'Sign-in', at }
    ]);
    const { ctx } = context(home, now, { switches: { browser: true, searches: true } });

    const events = await readAll(visitsSource, ctx);
    const id = `browser.visits:${chromeAt(at)}:nytimes.com` as const;
    assert.deepEqual(events.slice(0, 1), [
      {
        id,
        at: chromeAt(at),
        seen: now.toISOString(),
        source: 'browser.visits',
        kind: 'visit',
        handles: ['nytimes.com'],
        body: {
          title: 'Harbor Town Votes on New Ferry Line',
          host: 'nytimes.com',
          browser: 'Google Chrome'
        }
      }
    ]);
    assert.deepEqual(
      events.slice(1).map((e) => e.body.title),
      ['Reset', 'Query', 'Fragment', 'Sign-in']
    );
    assert.ok(!JSON.stringify(events).includes(KEY));
    assert.ok((await throughDoor(visitsSource, events)).includes(id));
  });

  test('with Searches and pages off, a visit is read by its site alone', async () => {
    const { visitsSource } = await import('../src/lib/server/sources/visits.ts');
    const home = newHome();
    const now = new Date();
    chromeHistory(home, [
      {
        url: 'https://www.example.com/story',
        title: 'A Made-up Story',
        at: new Date(now.getTime() - HOUR)
      }
    ]);
    const { ctx } = context(home, now, { switches: { browser: true, searches: false } });

    const events = await readAll(visitsSource, ctx);
    assert.deepEqual(
      events.map((e) => e.body),
      [{ title: 'example.com', host: 'example.com', browser: 'Google Chrome' }]
    );
  });

  test("a visit after the read's own moment is not read, and the cursor moves to the last visit read", async () => {
    const { visitsSource } = await import('../src/lib/server/sources/visits.ts');
    const home = newHome();
    const real = Date.now();
    const before = new Date(real - 3 * HOUR);
    chromeHistory(home, [
      { url: 'https://example.com/early', title: 'Early', at: before },
      { url: 'https://example.com/late', title: 'Late', at: new Date(real - HOUR) }
    ]);
    const now = new Date(real - 2 * HOUR);
    const { ctx, cursors } = context(home, now, { switches: { browser: true, searches: true } });

    const events = await readAll(visitsSource, ctx, new Date(real - 5 * HOUR).toISOString());
    assert.deepEqual(
      events.map((e) => e.body.title),
      ['Early']
    );
    assert.deepEqual(cursors, [chromeAt(before)]);
  });

  test('with no cursor, visits are read from two days back, and with none read the cursor is five seconds before now', async () => {
    const { visitsSource } = await import('../src/lib/server/sources/visits.ts');
    const home = newHome();
    const now = new Date();
    chromeHistory(home, [
      {
        url: 'https://example.com/old',
        title: 'Old',
        at: new Date(now.getTime() - 2 * DAY - HOUR)
      },
      {
        url: 'https://example.com/recent',
        title: 'Recent',
        at: new Date(now.getTime() - 2 * DAY + HOUR)
      }
    ]);
    const first = context(home, now, { switches: { searches: true } });
    assert.deepEqual(
      (await readAll(visitsSource, first.ctx)).map((e) => e.body.title),
      ['Recent']
    );

    const empty = context(newHome(), now, { switches: {} });
    assert.deepEqual(await readAll(visitsSource, empty.ctx), []);
    assert.deepEqual(empty.cursors, [new Date(now.getTime() - 5_000).toISOString()]);
  });

  test('with Browsing off, no visit is read and the cursor stays', async () => {
    const { visitsSource } = await import('../src/lib/server/sources/visits.ts');
    const home = newHome();
    const now = new Date();
    chromeHistory(home, [
      { url: 'https://example.com/story', title: 'Story', at: new Date(now.getTime() - HOUR) }
    ]);
    const { ctx, cursors } = context(home, now, { switches: { browser: false } });

    assert.deepEqual(await readAll(visitsSource, ctx), []);
    assert.deepEqual(cursors, []);
  });

  // ---------------------------------------------------------------------------
  // Files changed

  /** A finished process run, as the runner reports it. */
  const ran = (ok: boolean, stdout: string) => ({
    ok,
    stdout,
    stderr: '',
    code: ok ? 0 : 1,
    timedOut: false
  });

  test('a changed file is read by its name, with its place under the home as its handle, and gets through the door', async () => {
    const { filesSourceWith } = await import('../src/lib/server/sources/files.ts');
    const home = newHome();
    const docs = join(home, 'Documents');
    const now = new Date();
    const since = new Date(now.getTime() - 2 * MINUTE);
    const asked: string[][] = [];
    const source = filesSourceWith(async (file, args) => {
      asked.push([file, ...args]);
      return ran(
        true,
        [
          join(docs, 'Projects/acme-web-app/plan.md'),
          join(docs, 'Projects/acme-web-app/node_modules/x/index.js'),
          ''
        ].join('\n')
      );
    });
    const { ctx, cursors } = context(home, now, { folders: [docs] });

    const events = await readAll(source, ctx, since.toISOString());
    const where = '~/Documents/Projects/acme-web-app/plan.md';
    const id = `files.changes:${where}:${now.toISOString().slice(0, 13)}` as const;
    assert.deepEqual(events, [
      {
        id,
        at: now.toISOString(),
        seen: now.toISOString(),
        source: 'files.changes',
        kind: 'file',
        handles: [where],
        body: { name: 'plan.md' }
      }
    ]);
    assert.deepEqual(await throughDoor(source, events), [id]);
    assert.deepEqual(cursors, [now.toISOString()]);
    // Spotlight is asked for changes from the cursor up to the read's own moment, no later.
    const iso = (d: Date) => new Date(Math.floor(d.getTime() / 1000) * 1000).toISOString();
    assert.equal(asked.length, 1);
    assert.equal(asked[0][0], '/usr/bin/mdfind');
    assert.match(asked[0].at(-1)!, new RegExp(`>= \\$time\\.iso\\(${iso(since)}\\)`));
    assert.match(asked[0].at(-1)!, new RegExp(`<= \\$time\\.iso\\(${iso(now)}\\)`));
  });

  test("with no cursor, files are read from the read's own moment, with no look back", async () => {
    const { filesSourceWith } = await import('../src/lib/server/sources/files.ts');
    const home = newHome();
    const now = new Date();
    const asked: string[] = [];
    const source = filesSourceWith(async (_file, args) => {
      asked.push(args.at(-1)!);
      return ran(true, '');
    });
    const { ctx } = context(home, now, { folders: [join(home, 'Desktop')] });

    await readAll(source, ctx);
    const iso = new Date(Math.floor(now.getTime() / 1000) * 1000).toISOString();
    assert.match(asked[0], new RegExp(`>= \\$time\\.iso\\(${iso}\\)`));
  });

  test('with Files off or no folder picked, no file is read and the cursor stays', async () => {
    const { filesSourceWith } = await import('../src/lib/server/sources/files.ts');
    const home = newHome();
    let runs = 0;
    const source = filesSourceWith(async () => {
      runs++;
      return ran(true, join(home, 'Desktop', 'notes.md'));
    });
    for (const over of [
      { folders: [join(home, 'Desktop')], switches: { files: false } },
      { folders: [], switches: { files: true } }
    ]) {
      const { ctx, cursors } = context(home, new Date(), over);
      assert.deepEqual(await readAll(source, ctx), []);
      assert.deepEqual(cursors, []);
    }
    assert.equal(runs, 0);
  });

  // ---------------------------------------------------------------------------
  // AI coding sessions

  /** A Claude Code project folder with one session log last written at `at`. */
  function session(home: string, folder: string, at: Date, config = '.claude') {
    const projectDir = join(home, config, 'projects', folder);
    mkdirSync(projectDir, { recursive: true });
    const log = join(projectDir, 'session.jsonl');
    writeFileSync(log, '{}\n');
    utimesSync(log, at, at);
  }

  test('a session is read by its project, with its folder as its handle, and gets through the door', async () => {
    const { agentsSource } = await import('../src/lib/server/sources/agents.ts');
    const home = newHome();
    const now = new Date();
    const at = new Date(now.getTime() - MINUTE);
    const folder = '-Users-alex-Documents-GitHub-AcmeWebApp-platform';
    session(home, folder, at);
    session(home, '-Users-alex-code-later', new Date(now.getTime() + MINUTE), '.claude-work');
    session(home, '-Users-alex-code-old', new Date(now.getTime() - HOUR));
    session(home, '-private-tmp-scratch', at);
    const { ctx, cursors } = context(home, now, { switches: { agents: true } });

    const events = await readAll(
      agentsSource,
      ctx,
      new Date(now.getTime() - 2 * MINUTE).toISOString()
    );
    const id = `agents.sessions:${folder}:${at.toISOString().slice(0, 13)}` as const;
    assert.deepEqual(events, [
      {
        id,
        at: at.toISOString(),
        seen: now.toISOString(),
        source: 'agents.sessions',
        kind: 'agent',
        handles: [folder],
        body: { project: 'GitHub/AcmeWebApp' }
      }
    ]);
    assert.deepEqual(await throughDoor(agentsSource, events), [id]);
    assert.deepEqual(cursors, [now.toISOString()]);
  });

  test('with no cursor, sessions are read from two minutes back', async () => {
    const { agentsSource } = await import('../src/lib/server/sources/agents.ts');
    const home = newHome();
    const now = new Date();
    session(home, '-Users-alex-code-recent', new Date(now.getTime() - MINUTE));
    session(home, '-Users-alex-code-earlier', new Date(now.getTime() - 3 * MINUTE));
    const { ctx } = context(home, now);

    assert.deepEqual(
      (await readAll(agentsSource, ctx)).map((e) => e.body.project),
      ['recent']
    );
  });

  test('with AI sessions off, no session is read and the cursor stays', async () => {
    const { agentsSource } = await import('../src/lib/server/sources/agents.ts');
    const home = newHome();
    const now = new Date();
    session(home, '-Users-alex-code-orchard', new Date(now.getTime() - MINUTE));
    const { ctx, cursors } = context(home, now, { switches: { agents: false } });

    assert.deepEqual(await readAll(agentsSource, ctx), []);
    assert.deepEqual(cursors, []);
  });

  // ---------------------------------------------------------------------------
  // Jumping a cursor to now

  test('after a breather, pages, files and sessions read on from now, and a cursor never moves back', async () => {
    const { visitsSource } = await import('../src/lib/server/sources/visits.ts');
    const { filesSource } = await import('../src/lib/server/sources/files.ts');
    const { agentsSource } = await import('../src/lib/server/sources/agents.ts');
    const now = new Date();
    const { ctx } = context(newHome(), now);
    const earlier = new Date(now.getTime() - HOUR).toISOString();
    const later = new Date(now.getTime() + HOUR).toISOString();
    for (const source of [visitsSource, filesSource, agentsSource]) {
      assert.equal(await source.cursorNow(ctx, earlier), now.toISOString(), source.id);
      assert.equal(await source.cursorNow(ctx, later), later, source.id);
    }
  });

  // ---------------------------------------------------------------------------
  // The calendar

  const APPLE_EPOCH = 978_307_200;
  const appleTime = (d: Date) => Math.floor(d.getTime() / 1000) - APPLE_EPOCH;
  const appleIso = (d: Date) => new Date((appleTime(d) + APPLE_EPOCH) * 1000).toISOString();

  test('the calendar logs every event from two days back to 400 days ahead on every read, and keeps no cursor', async () => {
    const { calendarSource } = await import('../src/lib/server/sources/calendar.ts');
    const home = newHome();
    const now = new Date();
    const at = (ms: number) => new Date(now.getTime() + ms);
    calendarDb(home, [
      { title: 'Too long ago', at: at(-2 * DAY - MINUTE) },
      { title: 'Pottery class', at: at(-2 * DAY + MINUTE), place: 'Clay Studio' },
      { title: 'Dentist', at: at(400 * DAY - MINUTE) },
      { title: 'Too far ahead', at: at(400 * DAY + MINUTE) }
    ]);
    const { ctx, cursors } = context(home, now, { switches: { calendar: true } });

    const read = await readAll(calendarSource, ctx);
    const events = read.filter((e) => e.kind === 'calendar-event');
    assert.deepEqual(
      events.map((e) => e.body.title),
      ['Pottery class', 'Dentist']
    );
    // The read ends with its mark, a count only, so an empty window still replaces the last.
    assert.deepEqual(
      read.slice(-1).map((e) => [e.kind, e.body]),
      [['calendar-read', { events: 2 }]]
    );
    // A second read logs the same window again.
    assert.deepEqual(
      (await readAll(calendarSource, ctx)).map((e) => e.id),
      read.map((e) => e.id)
    );
    assert.deepEqual(cursors, []);
  });

  test("a calendar event is logged with the calendar's own fields, its calendar and place as handles, and reads back as the same event", async () => {
    const { calendarEvent, calendarSource } = await import('../src/lib/server/sources/calendar.ts');
    const home = newHome();
    const now = new Date();
    const start = new Date(now.getTime() + DAY);
    calendarDb(home, [
      { title: 'Pottery class', at: start, place: 'Clay Studio' },
      { title: 'Reading hour', at: new Date(now.getTime() + 2 * DAY) }
    ]);
    const { ctx } = context(home, now, { switches: { calendar: true } });

    const events = await readAll(calendarSource, ctx);
    const s = appleTime(start);
    const body = {
      id: `1:${s}`,
      eventId: 1,
      title: 'Pottery class',
      start: appleIso(start),
      end: new Date((s + 3_600 + APPLE_EPOCH) * 1000).toISOString(),
      allDay: false,
      calendar: 'Home',
      location: 'Clay Studio',
      people: 0,
      repeats: false,
      call: false,
      cancelled: false,
      invited: false
    };
    assert.deepEqual(events[0], {
      id: `calendar.live:1:${s}`,
      at: appleIso(start),
      seen: now.toISOString(),
      source: 'calendar.live',
      kind: 'calendar-event',
      handles: ['Home', 'Clay Studio'],
      body
    });
    assert.deepEqual(events[1].handles, ['Home']);
    assert.ok(!('location' in events[1].body));
    assert.deepEqual(calendarEvent(events[0]), body);
    assert.equal(calendarEvent({ ...events[0], body: { ...body, eventId: '1' } }), null);
    assert.deepEqual(
      await throughDoor(calendarSource, events),
      events.map((e) => e.id)
    );
  });

  test('with the calendar not switched on, nothing is read', async () => {
    const { calendarSource } = await import('../src/lib/server/sources/calendar.ts');
    const home = newHome();
    const now = new Date();
    calendarDb(home, [{ title: 'Pottery class', at: new Date(now.getTime() + DAY) }]);
    for (const switches of [{}, { calendar: false }] as Record<string, boolean>[]) {
      const { ctx } = context(home, now, { switches });
      assert.deepEqual(await readAll(calendarSource, ctx), []);
    }
  });

  // ---------------------------------------------------------------------------
  // The app in front. The fake stands in for the process runner: lsappinfo's output is printed as
  // it prints it, and the title read runs the real script's text here, in this process, against a
  // made-up System Events that says whether the app was frontmost before and after its window was
  // read. Nothing runs lsappinfo or osascript.

  const ASN = 'ASN:0x0-0x25025:';

  interface FrontApp {
    name: string;
    bundle: string;
    pid: number;
    title: string;
    /** Whether System Events calls it frontmost before, then after, its window's title is read. */
    frontmost: [boolean, boolean];
  }

  const CODE: FrontApp = {
    name: 'Code',
    bundle: 'com.microsoft.VSCode',
    pid: 706,
    title: 'Plan.md',
    frontmost: [true, true]
  };

  /** A process runner for a Mac where `state.front` is the app in front, or none. */
  function fakeMac(state: { front: FrontApp | null }) {
    return async (file: string, args: string[]) => {
      const app = state.front;
      if (file === '/usr/bin/lsappinfo' && args[0] === 'front')
        return ran(true, app ? `${ASN}\n` : '');
      if (file === '/usr/bin/lsappinfo' && args[0] === 'info' && app)
        return ran(
          true,
          `"LSDisplayName"="${app.name}"\n"CFBundleIdentifier"="${app.bundle}"\n"pid"=${app.pid}\n`
        );
      if (file === '/usr/bin/osascript' && app) {
        let windowRead = false;
        const process = {
          bundleIdentifier: () => app.bundle,
          frontmost: () => app.frontmost[windowRead ? 1 : 0],
          windows: [
            {
              name: () => {
                windowRead = true;
                return app.title;
              }
            }
          ]
        };
        const Application = (name: string) => {
          assert.equal(name, 'System Events');
          return {
            processes: {
              whose: (q: { unixId: number }) => (q.unixId === app.pid ? [process] : [])
            }
          };
        };
        const [, , , script, ...argv] = args;
        const run = new Function('Application', `${script}\nreturn run;`)(Application) as (
          argv: string[]
        ) => string;
        return ran(true, `${run(argv)}\n`);
      }
      return ran(false, '');
    };
  }

  /**
   * Puts `app` in front, looks twice 20 s apart, then moves the clock one more look on with no app
   * in front and looks once more, with no sweep. A day processor that listens to the front's kinds is passed to each
   * look, or with `list: 'default'` joins the core's one list for the stretch and no list is
   * passed. Returns the events it was given when the stretch ended, and what the log still holds
   * of the front's kinds after the processors ran.
   */
  async function stretchIn(
    t: import('node:test').TestContext,
    app: FrontApp,
    list: 'passed' | 'default' = 'passed'
  ) {
    const { memory } = await import('@uuli/memory');
    const { FRONT_MS, sampleFront } = await import('../src/lib/server/sources/front.ts');
    const { PROCESSORS } = await import('../src/lib/server/processors/index.ts');
    const mem = await memory();
    await mem.setSetting('access', {
      aiReadsText: true,
      sources: {},
      folders: [],
      deep: { documents: false, searches: false, aiPrompts: false, fullDisk: false }
    });
    await mem.setSetting('watch', { on: true, pausedUntil: null, aiSort: false, cursors: {} });

    // Five minutes behind real time, so a clock left ahead cannot keep this process from exiting.
    let clock = Date.now() - 300_000;
    const since = clock;
    const now = t.mock.method(Date, 'now', () => clock);
    const given: { id: string; kind: string; at: string; body: unknown }[] = [];
    const day = {
      id: 'test.day',
      listens: ['focus', 'window'],
      active: async () => true,
      run: async (events: { id: string; kind: string; at: string; body: unknown }[]) => {
        for (const { id, kind, at, body } of events) given.push({ id, kind, at, body });
      }
    };
    const state: { front: FrontApp | null } = { front: app };
    const exec = fakeMac(state);
    const look = () => (list === 'passed' ? sampleFront(exec, [day]) : sampleFront(exec));
    // The one list is a module's array; the test's processor is in it only for this stretch.
    if (list === 'default') PROCESSORS.push(day);
    try {
      await look();
      clock += FRONT_MS;
      await look();
      assert.equal(given.length, 0, 'nothing is logged while the stretch goes on');
      clock += FRONT_MS;
      state.front = null;
      await look();
    } finally {
      now.mock.restore();
      if (list === 'default') PROCESSORS.splice(PROCESSORS.indexOf(day), 1);
    }
    return { since, given, left: await mem.events({ kinds: ['focus', 'window'] }) };
  }

  test('a stretch in one app is logged when it ends, as one focus event and one window event per title, and the processors run over it then', async (t) => {
    const { since, given, left } = await stretchIn(t, CODE);
    const at = new Date(since).toISOString();
    assert.deepEqual(given, [
      {
        id: `apps.front:${since}`,
        kind: 'focus',
        at,
        body: { app: 'Code', minutes: 40 / 60 }
      },
      {
        id: `apps.front:${since}:0`,
        kind: 'window',
        at,
        body: { app: 'Code', title: 'Plan.md', minutes: 40 / 60 }
      }
    ]);
    // The processor passed them, so the log keeps no title: its moment is its one home.
    assert.deepEqual(left, []);
  });

  test('a window title is not kept when its app was not frontmost just before or just after the title was read', async (t) => {
    for (const frontmost of [
      [true, false],
      [false, true]
    ] as [boolean, boolean][]) {
      const { since, given } = await stretchIn(t, { ...CODE, frontmost });
      assert.deepEqual(
        given.map((e) => e.id),
        [`apps.front:${since}`],
        `frontmost before and after: ${frontmost.join(', ')}`
      );
    }
  });

  test("a look given no processor list runs the core's one list when a stretch ends", async (t) => {
    const { since, given, left } = await stretchIn(t, CODE, 'default');
    assert.deepEqual(
      given.map((e) => e.id),
      [`apps.front:${since}`, `apps.front:${since}:0`]
    );
    assert.deepEqual(left, []);
  });
});

describe('the watcher end to end', () => {
  // The watcher end to end: each source read into the log by a sweep, the processors turning it
  // into the day's moments and the list, and what leaves the log once processed. Covers what a
  // breather keeps out, what a past read and a secret address keep out, and the calendar re-read
  // on every sweep. Each test reads a made-up home of its own: a chat database, Chrome history, a
  // calendar and contacts. The app in front is tested in front-stretch.test.ts. Every name and
  // address is made up.
  before(emptyMemory);
  // A temp folder of its own: each test moves `UULI_SCAN_HOME` to a new home in it, which the
  // sources read on every call.
  const dir = mkdtempSync(join(tmpdir(), 'uuli-watch-sources-'));
  after(() => rmSync(dir, { recursive: true, force: true }));

  const MINUTE = 60_000;
  const HOUR = 3_600_000;
  const DAY = 86_400_000;
  const NOW = new Date();
  const ago = (ms: number) => new Date(NOW.getTime() - ms);
  const ahead = (ms: number) => new Date(NOW.getTime() + ms);

  const ROBIN = 'robin@example.com';
  const MARCO = 'marco.diaz@example.com';

  // ---------------------------------------------------------------------------
  // A made-up home per test, and a memory emptied of the last test's day.

  let homes = 0;
  let home = '';

  beforeEach(async () => {
    home = join(dir, `home-${++homes}`);
    mkdirSync(home, { recursive: true });
    process.env.UULI_SCAN_HOME = home;
    const mem = await memory();
    for (const table of ['events', 'moments', 'keepers', 'writing'])
      await mem.db.query(`delete from ${table}`);
    await mem.db.query(`delete from nodes where type = 'entity'`);
    for (const key of ['watch', 'writing-choice', 'writing-state'])
      await mem.db.query(`delete from settings where key = $1`, [key]);
    await mem.setSetting('sources', {});
    await mem.setSetting('processors', {});
    await mem.setSetting('access', access({}));
  });

  // The writing study embeds what it keeps: each text gets its own direction, so no line is close
  // by meaning to another and none is dropped as a near copy.
  before(() => useEmbedder(byPlace));
  after(() => useEmbedder(null));

  /** The user's yeses: the deep switches named here on, every other one off. */
  function access(on: Partial<DeepChoice>, sources: Record<string, boolean> = {}): AccessChoice {
    return {
      sources,
      folders: [],
      deep: {
        documents: false,
        searches: false,
        aiPrompts: false,
        fullDisk: false,
        ...on
      }
    };
  }

  async function watching(on: boolean): Promise<void> {
    await (await memory()).setSetting('watch', { on, pausedUntil: null, aiSort: false });
  }

  /**
   * Waits for the sweep that turning the watcher on or resuming starts without waiting for it.
   * `sweepNow` marks itself running before its first await, so the mark is up when `setWatch` or
   * `setReads` returns.
   */
  async function sweepStartedDone(): Promise<void> {
    const g = globalThis as { uuliWatch?: { running?: boolean } };
    while (g.uuliWatch?.running) await new Promise((r) => setTimeout(r, 5));
  }

  // ---------------------------------------------------------------------------
  // Made-up stores in the home

  const sqlite = (file: string, sql: string) => {
    mkdirSync(dirname(file), { recursive: true });
    execFileSync('/usr/bin/sqlite3', [file], { input: sql });
  };

  const appleSeconds = (d: Date) => Math.floor(d.getTime() / 1000) - 978_307_200;
  const chatDbPath = () => join(home, 'Library', 'Messages', 'chat.db');

  /** A Messages database with one one-to-one chat with `handle`. */
  function chatDb(handle: string): void {
    sqlite(
      chatDbPath(),
      `create table handle (ROWID integer primary key, id text);
  create table chat (ROWID integer primary key, chat_identifier text, display_name text, style integer);
  create table chat_message_join (chat_id integer, message_id integer);
  create table message (ROWID integer primary key, guid text, date integer, is_from_me integer, text text, attributedBody blob,
    handle_id integer, associated_message_type integer default 0, item_type integer default 0, thread_originator_guid text);
  insert into handle values (1, '${handle}');
  insert into chat values (1, '${handle}', null, 45);`
    );
  }

  function addMessage(row: number, at: Date, text: string, fromMe = false): void {
    const ns = BigInt(appleSeconds(at)) * 1_000_000_000n;
    sqlite(
      chatDbPath(),
      `insert into message (ROWID, date, is_from_me, text, handle_id) values (${row}, ${ns}, ${fromMe ? 1 : 0}, '${text}', 1);
  insert into chat_message_join values (1, ${row});`
    );
  }

  /** Contacts with one person, as the AddressBook keeps them. */
  function contacts(first: string, last: string, email: string): void {
    sqlite(
      join(
        home,
        'Library/Application Support/AddressBook/Sources/0F7A2C1E-TEST/AddressBook-v22.abcddb'
      ),
      `create table ZABCDRECORD (Z_PK integer primary key, ZFIRSTNAME text, ZLASTNAME text, ZORGANIZATION text);
  create table ZABCDPHONENUMBER (Z_PK integer primary key, ZOWNER integer, ZFULLNUMBER text);
  create table ZABCDEMAILADDRESS (Z_PK integer primary key, ZOWNER integer, ZADDRESS text);
  insert into ZABCDRECORD values (1, '${first}', '${last}', null);
  insert into ZABCDEMAILADDRESS values (1, 1, '${email}');`
    );
  }

  const chromiumTime = (d: Date) => (Math.floor(d.getTime() / 1000) + 11_644_473_600) * 1_000_000;

  /** Chrome's History, one visit per row. */
  function chromeHistory(visits: { url: string; title: string; at: Date }[]): void {
    sqlite(
      join(home, 'Library', 'Application Support', 'Google', 'Chrome', 'Default', 'History'),
      [
        'create table urls (id integer primary key, url text, title text, visit_count integer, last_visit_time integer);',
        'create table visits (id integer primary key, url integer, visit_time integer, visit_duration integer);',
        ...visits.flatMap((v, i) => [
          `insert into urls (id, url, title) values (${i + 1}, '${v.url}', '${v.title}');`,
          `insert into visits (url, visit_time) values (${i + 1}, ${chromiumTime(v.at)});`
        ])
      ].join('\n')
    );
  }

  // ---------------------------------------------------------------------------
  // What the day holds

  async function moments(source: string) {
    const r = await (
      await memory()
    ).db.query<{ id: string; at: Date; title: string; detail: string | null }>(
      `select id, at, title, detail from moments where source = $1 order by at`,
      [source]
    );
    return r.rows;
  }

  const momentIds = async (source: string) => (await moments(source)).map((m) => m.id);

  async function messageEventIds(): Promise<string[]> {
    return (await (await memory()).events({ sources: ['messages'] })).map((e) => e.id);
  }

  /** Watching on and Messages on, with Robin's chat and one message from him already noted. */
  async function watchingRobin(): Promise<void> {
    await (await memory()).setSetting('access', access({ messages: true }));
    await watching(true);
    chatDb(ROBIN);
    addMessage(1, ago(3 * HOUR), 'The harbor walk is on for Sunday');
    await sweepNow({ now: NOW });
    assert.deepEqual(await momentIds('messages'), ['imessage:1']);
  }

  // ---------------------------------------------------------------------------
  // A breather

  test('a message a scan logs during a breather never becomes part of the day, and one after it does', async () => {
    await watchingRobin();
    await setWatch('pause', 30, { now: NOW });
    addMessage(2, ago(2 * HOUR), 'Did you book the ferry for the harbor walk?');
    // A scan during the breather reads Messages and logs what is new, as the scan does.
    await readSource(messagesSource, { now: NOW, from: ago(30 * DAY), processors: PROCESSORS });
    assert.ok((await messageEventIds()).includes('messages:imessage:2'), 'the scan logged it');

    await setWatch('resume', undefined, { now: NOW });
    await sweepStartedDone();
    addMessage(3, ago(HOUR), 'Bring a coat for the harbor walk');
    await sweepNow({ now: NOW });
    assert.deepEqual(await momentIds('messages'), ['imessage:1', 'imessage:3']);
  });

  test('messages that arrive during a breather are never logged after a resume, and later ones are', async () => {
    await watchingRobin();
    await setWatch('pause', null, { now: NOW });
    addMessage(2, ago(2 * HOUR), 'Did you book the ferry for the harbor walk?');
    await setWatch('resume', undefined, { now: NOW });
    await sweepStartedDone();
    assert.deepEqual(await messageEventIds(), ['messages:imessage:1']);

    addMessage(3, ago(HOUR), 'Bring a coat for the harbor walk');
    await sweepNow({ now: NOW });
    assert.deepEqual(await messageEventIds(), ['messages:imessage:1', 'messages:imessage:3']);
    assert.deepEqual(await momentIds('messages'), ['imessage:1', 'imessage:3']);
  });

  test("a breather that ends by its clock skips its gap's messages as a resume does, and logs later ones", async () => {
    await watchingRobin();
    await setWatch('pause', 30, { now: NOW });
    addMessage(2, ago(2 * HOUR), 'Did you book the ferry for the harbor walk?');
    // The first sweep after the breather's end resumes it; nobody pressed resume.
    assert.notEqual(await sweepNow({ now: ahead(31 * MINUTE) }), null);
    assert.deepEqual(await messageEventIds(), ['messages:imessage:1']);

    addMessage(3, ago(HOUR), 'Bring a coat for the harbor walk');
    await sweepNow({ now: ahead(32 * MINUTE) });
    assert.deepEqual(await messageEventIds(), ['messages:imessage:1', 'messages:imessage:3']);
    assert.deepEqual(await momentIds('messages'), ['imessage:1', 'imessage:3']);
  });

  test('messages from a breather taken with Messages off stay out when Messages is turned back on after the resume', async () => {
    await watchingRobin();
    await setWatch('pause', null, { now: NOW });
    await setReads({ messages: false });
    addMessage(2, ago(2 * HOUR), 'Did you book the ferry for the harbor walk?');
    await setWatch('resume', undefined, { now: NOW });
    await sweepStartedDone();
    // Turning Messages on starts a sweep of its own.
    await setReads({ messages: true });
    await sweepStartedDone();
    assert.deepEqual(await messageEventIds(), ['messages:imessage:1']);

    addMessage(3, ago(HOUR), 'Bring a coat for the harbor walk');
    await sweepNow({ now: NOW });
    assert.deepEqual(await messageEventIds(), ['messages:imessage:1', 'messages:imessage:3']);
  });

  // ---------------------------------------------------------------------------
  // Reads at a past time, and pages

  test('a sweep at a past time notes what came before it and nothing after it', async () => {
    await (await memory()).setSetting('access', access({ messages: true }));
    await watching(true);
    chatDb(ROBIN);
    addMessage(1, ago(6 * DAY), 'The harbor walk is on for Sunday');
    addMessage(2, ago(DAY), 'Bring a coat for the harbor walk');
    const past = ago(5 * DAY);
    await sweepNow({ now: past });
    const day = await moments('messages');
    assert.deepEqual(
      day.map((m) => m.id),
      ['imessage:1']
    );
    assert.ok(day.every((m) => m.at.getTime() <= past.getTime()));
  });

  test('visits with opaque paths contribute site names', async () => {
    const KEY = 'Xk9vQ2mP7rT4wZ8bN3cJ6hL1qA';
    await (await memory()).setSetting('access', access({}, { browser: true }));
    await watching(true);
    chromeHistory([
      {
        url: 'https://www.nytimes.com/2026/11/16/world/story.html',
        title: 'Harbor Town Votes on New Ferry Line',
        at: ago(HOUR)
      },
      {
        url: `https://example.com/reset/${KEY}`,
        title: 'Reset your password',
        at: ago(HOUR - 1000)
      },
      { url: `https://example.com/a?token=${KEY}`, title: 'Signed in', at: ago(HOUR - 2000) }
    ]);
    await sweepNow();
    assert.deepEqual(
      (await moments('browser')).map((m) => [m.title, m.detail]),
      [
        ['nytimes.com', 'nytimes.com'],
        ['example.com', 'example.com'],
        ['example.com', 'example.com']
      ]
    );
  });

  test('a page title is kept once, in its moment, and its visit leaves the log', async () => {
    const TITLE = 'Harbor Town Votes on New Ferry Line';
    await (await memory()).setSetting('access', access({ searches: true }, { browser: true }));
    await watching(true);
    chromeHistory([
      { url: 'https://www.nytimes.com/world/harbor-town-ferry.html', title: TITLE, at: ago(HOUR) }
    ]);
    await sweepNow();
    assert.deepEqual(
      (await moments('browser')).map((m) => [m.title, m.detail]),
      [[TITLE, 'nytimes.com']]
    );
    assert.deepEqual(await (await memory()).events({ kinds: ['visit'] }), []);
  });

  // ---------------------------------------------------------------------------
  // Message text in the log

  test('message text leaves the log once it is processed, and the people replay still names the sender', async () => {
    const mem = await memory();
    await mem.setSetting('access', access({ messages: true }));
    await watching(true);
    contacts('Marco', 'Diaz', MARCO);
    chatDb(MARCO);
    addMessage(1, ago(2 * HOUR), 'The ferry leaves at nine on Saturday');
    addMessage(2, ago(HOUR), 'Can you bring the map for the harbor walk?');
    await sweepNow({ now: NOW });

    const named = async () =>
      (
        await mem.db.query<{ label: string }>(
          `select label from nodes where type = 'entity' and facts->>'by' = $1`,
          [people.id]
        )
      ).rows.map((r) => r.label);
    assert.deepEqual(await momentIds('messages'), ['imessage:1', 'imessage:2']);
    assert.deepEqual(await named(), ['Marco Diaz']);
    const logged = await mem.events({ kinds: ['message'] });
    assert.equal(logged.length, 2);
    for (const e of logged) {
      assert.equal(e.body.text, undefined, e.id);
      assert.deepEqual(
        [e.body.sender, e.body.fromMe, e.body.conversation, typeof e.at],
        ['Marco Diaz', false, MARCO, 'string'],
        e.id
      );
    }

    // A new version of the people processor replays the log from the start, without the text.
    await runProcessors([{ ...people, version: people.version + 1 }], { now: NOW });
    assert.deepEqual(await named(), ['Marco Diaz']);

    // With watching off, a read still takes the text out once the processors have run.
    await watching(false);
    addMessage(3, ago(MINUTE), 'See you at the pier');
    await readSource(messagesSource, { now: NOW, processors: PROCESSORS });
    const all = await mem.events({ kinds: ['message'] });
    assert.equal(all.length, 3);
    assert.ok(all.every((e) => e.body.text === undefined));
  });

  test('turning on study how I write reads a year of sent lines with watching off, and again after it is turned off and on', async () => {
    const LINE_C = 'The lighthouse tour leaves from the north pier at nine on Saturday morning';
    const LINE_D = 'I will bring the folding chairs and a flask of tea for the harbor concert';
    const mem = await memory();
    await mem.setSetting('access', access({ messages: true }));
    await watching(false);
    await mem.setSetting('writing-choice', { study: true });
    chatDb(ROBIN);
    addMessage(1, ago(200 * DAY), LINE_C, true);
    addMessage(2, ago(10 * DAY), LINE_D, true);

    const kept = async () =>
      (
        await mem.db.query<{ text: string }>(
          `select text from writing where source = 'messages' order by at`
        )
      ).rows.map((r) => r.text);
    await refreshCorpus();
    assert.deepEqual(await kept(), [LINE_C, LINE_D]);

    await forgetState();
    assert.deepEqual(await kept(), []);
    await refreshCorpus();
    assert.ok((await kept()).includes(LINE_C));
    assert.ok((await mem.events({ kinds: ['message'] })).every((e) => e.body.text === undefined));
  });

  // ---------------------------------------------------------------------------
  // The calendar, logged afresh on every sweep

  async function watchingCalendar(): Promise<void> {
    await (await memory()).setSetting('access', access({ calendar: true }, { calendar: true }));
    await watching(true);
  }

  test('a calendar event first read three days ahead becomes a moment once it is within two days', async () => {
    await watchingCalendar();
    calendarDb(home, [{ title: 'Harbor boat trip', at: ahead(3 * DAY) }]);
    await sweepNow({ now: NOW });
    assert.deepEqual(await moments('calendar'), []);
    await sweepNow({ now: ahead(1.5 * DAY) });
    assert.deepEqual(
      (await moments('calendar')).map((m) => m.title),
      ['Harbor boat trip']
    );
  });

  test('a calendar event deleted from the calendar leaves the log and makes no moment', async () => {
    await watchingCalendar();
    calendarDb(home, [{ title: 'Harbor boat trip', at: ahead(3 * DAY) }]);
    await sweepNow({ now: NOW });
    sqlite(calendarDbPath(home), 'delete from CalendarItem; delete from OccurrenceCache;');
    await sweepNow({ now: ahead(1.5 * DAY) });
    assert.deepEqual(await (await memory()).events({ kinds: ['calendar-event'] }), []);
    assert.deepEqual(await moments('calendar'), []);
  });

  test('a sweep that finds no new calendar event still retires a plan whose day has passed', async () => {
    await watchingCalendar();
    calendarDb(home, [{ title: 'Island ferry', at: ahead(5 * DAY) }]);
    await sweepNow({ now: NOW });
    const mem = await memory();
    await mem.db.query(
      `insert into keepers (id, kind, title, due) values ('plan-ferry', 'plan', 'Ferry to the island', $1)`,
      [ahead(DAY).toISOString()]
    );
    await sweepNow({ now: ahead(2 * DAY) });
    const r = await mem.db.query<{ status: string }>(
      `select status from keepers where id = 'plan-ferry'`
    );
    assert.equal(r.rows[0]?.status, 'past');
  });
});
