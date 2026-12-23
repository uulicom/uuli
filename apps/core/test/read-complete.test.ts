// Only a complete read ends anything: a scan or a source that names a part it could not read
// keeps what it found, writes no gone, ends no topic and stores the gap; a whole read clears it.
// A source's first finished read is when the list starts, even when it found nothing. Every
// scanner here is a test one, and every name and address is made up.
import '../../../packages/platform/test/mac-fixtures.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, mock, test } from 'node:test';
import type { AccessChoice, RawItem, ReadContext, Source, SourceKind } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';
import { sameVector } from './fake-embed.ts';

const dir = useThrowawayHome('read-complete', { scan: true, tmp: true });
const home = join(dir, 'home');
// The run reads the login shell's PATH; `true` prints nothing, so no login shell starts.
process.env.SHELL = '/usr/bin/true';

type RereadSource = import('#lib/server/sources/read.ts').RereadSource;
const real = await import('#lib/server/sources/messages.ts');
/** When set, the messages source says WhatsApp's database could not be opened. */
let whatsAppUnreadable = false;
const messagesSource = {
  ...real.messagesSource,
  readFrom(ctx, since, from, covered) {
    if (whatsAppUnreadable) ctx.missed('WhatsApp', 'unreadable');
    return real.messagesSource.readFrom(ctx, since, from, covered);
  }
} satisfies RereadSource;
// The scan reads this messages source; everything else in the module stays as it is.
mock.module('#lib/server/sources/messages.ts', { namedExports: { ...real, messagesSource } });

const { SOURCE_KINDS } = await import('@uuli/contract');
const { itemId } = await import('@uuli/funnel');
type Scanner = import('@uuli/funnel').Scanner;
const { memory } = await import('@uuli/memory');
const { useEmbedder } = await import('@uuli/models');
const { scanAll, TOPIC_SOURCES, wholeBodies } = await import('#lib/server/sources/scan.ts');
const { firstReadAt, readSource } = await import('#lib/server/sources/read.ts');
const { gapLine, noteGaps, readGaps } = await import('#lib/server/sources/gaps.ts');
type Phase = import('@uuli/contract').ScanProgress['phase'];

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
const C = app('Driftwood');

/** A test apps scanner that returns `items`, naming each of `missed` as a part it could not read. */
function appsScanner(items: RawItem[], missed: string[] = []): Scanner {
  return {
    kind: 'apps',
    label: 'apps',
    reads: 'test',
    run: async (ctx) => {
      for (const part of missed) ctx.missed(part, 'denied');
      return items;
    }
  };
}
const failing: Scanner = {
  kind: 'apps',
  label: 'apps',
  reads: 'test',
  run: async () => {
    throw new Error('the made-up disk went away');
  }
};

const choice = (sources: Partial<Record<SourceKind, boolean>>, messages = false): AccessChoice => ({
  sources,
  folders: [],
  deep: { documents: false, searches: false, aiPrompts: false, fullDisk: false, messages }
});
const onlyApps = choice({ apps: true });

const scan = (c: AccessChoice, scanners: Partial<Record<SourceKind, Scanner>>, now = NOW) =>
  scanAll(c, { now, onProgress: () => {}, scanners });

const goneEvents = async () => (await memory()).events({ kinds: ['gone'] });
const itemEvents = async (source: string) =>
  (await (await memory()).events({ sources: [source] })).filter((e) => e.kind === 'item');

async function savedEntry(id: string) {
  const all = await (await memory()).getSetting<Record<string, object>>('sources');
  return all?.[id];
}

const ROBIN = 'robin@example.com';
const SAM = 'sam@example.com';
const CHAT_DB = join(home, 'Library', 'Messages', 'chat.db');
const appleNs = (d: Date) => BigInt(Math.floor(d.getTime() / 1000) - 978_307_200) * 1_000_000_000n;

/** A Messages database with one one-to-one chat each with Robin and with Sam, and no messages. */
function chatDb(): void {
  rmSync(CHAT_DB, { force: true });
  mkdirSync(join(home, 'Library', 'Messages'), { recursive: true });
  execFileSync('/usr/bin/sqlite3', [CHAT_DB], {
    input: `create table handle (ROWID integer primary key, id text);
create table chat (ROWID integer primary key, chat_identifier text, display_name text, style integer);
create table chat_message_join (chat_id integer, message_id integer);
create table message (ROWID integer primary key, guid text, date integer, is_from_me integer, text text, attributedBody blob,
  handle_id integer, associated_message_type integer default 0, item_type integer default 0, thread_originator_guid text);
insert into handle values (1, '${ROBIN}'), (2, '${SAM}');
insert into chat values (1, '${ROBIN}', null, 45), (2, '${SAM}', null, 45);`
  });
}

/** A message in chat `chat` (1 Robin, 2 Sam), from that person. */
function addMessage(row: number, chat: 1 | 2, at: Date, text: string): void {
  execFileSync('/usr/bin/sqlite3', [CHAT_DB], {
    input: `insert into message (ROWID, date, is_from_me, text, handle_id) values (${row}, ${appleNs(at)}, 0, '${text}', ${chat});
insert into chat_message_join values (${chat}, ${row});`
  });
}

async function messagesOn(on: boolean): Promise<void> {
  await (await memory()).setSetting('access', choice({ messages: on }, on));
}

beforeEach(async () => {
  const mem = await memory();
  await mem.resetGathered();
  await mem.setSetting('sources', {});
  await mem.setSetting('processors', {});
  await mem.setSetting('read-gaps', {});
  await messagesOn(false);
  whatsAppUnreadable = false;
  chatDb();
});

test('a scanner that misses nothing ends done, writes gone, reads in full and clears its gap', async () => {
  await noteGaps('apps', NOW.toISOString(), [{ part: 'Robin’s work profile', why: 'denied' }]);
  await scan(onlyApps, { apps: appsScanner([A, B]) });

  const whole = await scan(onlyApps, { apps: appsScanner([A]) });
  assert.equal(whole.phases.apps, 'done');
  assert.deepEqual(
    (await goneEvents()).map((e) => e.body.itemId),
    [itemId(B)]
  );
  assert.ok(whole.readInFull.has('apps'));
  assert.ok(!whole.partial.has('apps'));
  assert.deepEqual(await readGaps(), []);
});

test('a scanner that names a missed part ends partial: its new item is kept, nothing is gone, and its gap is stored', async () => {
  await scan(onlyApps, { apps: appsScanner([A, B]) });

  const part = await scan(onlyApps, { apps: appsScanner([A, C], ['Robin’s work profile']) });
  assert.equal(part.phases.apps, 'partial');
  assert.ok(part.partial.has('apps'));
  assert.ok(
    (await itemEvents('apps')).some((e) => e.body.itemId === itemId(C)),
    'the new item is logged'
  );
  assert.deepEqual(await goneEvents(), [], 'B may be in the part it missed');
  assert.ok(!part.readInFull.has('apps'), 'so no topic it rests on ends');
  const gaps = await readGaps();
  assert.deepEqual(
    gaps.map((g) => [g.kind, g.missed]),
    [['apps', [{ part: 'Robin’s work profile', why: 'denied' }]]]
  );
});

test('a scanner that throws ends in error and writes nothing', async () => {
  await scan(onlyApps, { apps: appsScanner([A, B]) });
  const before = (await (await memory()).events({})).length;

  const threw = await scan(onlyApps, { apps: failing });
  assert.equal(threw.phases.apps, 'error');
  assert.equal((await (await memory()).events({})).length, before);
  assert.deepEqual(await readGaps(), []);
});

test('a complete read after a partial one clears the gap', async () => {
  await scan(onlyApps, { apps: appsScanner([A], ['Robin’s work profile']) });
  assert.deepEqual(
    (await readGaps()).map((g) => g.kind),
    ['apps']
  );

  await scan(onlyApps, { apps: appsScanner([A]) });
  assert.deepEqual(await readGaps(), []);
});

test('a source that names a missed part ends partial, keeps its events and cursor and stores the gap', async () => {
  const halfRead: Source = {
    id: 'test.half',
    reads: 'Nothing real',
    runs: { everyMinutes: 2 },
    async *read(ctx) {
      yield {
        id: 'test.half:1',
        at: NOW.toISOString(),
        seen: NOW.toISOString(),
        source: 'test.half',
        kind: 'note',
        handles: [],
        body: { note: 'a harbor note' }
      };
      // readSource hands every source a ReadContext; the contract's `read` names only its base.
      (ctx as ReadContext).missed('the second made-up store', 'timeout');
      ctx.cursor('1');
    }
  };
  const r = await readSource(halfRead, { now: NOW, processors: [] });
  assert.deepEqual(
    [r.phase, r.admitted, r.missed],
    ['partial', 1, [{ part: 'the second made-up store', why: 'timeout' }]]
  );
  assert.equal((await (await memory()).events({ sources: ['test.half'] })).length, 1);
  assert.deepEqual(await savedEntry('test.half'), { cursor: '1', firstRead: NOW.toISOString() });
  assert.deepEqual(
    (await readGaps()).map((g) => [g.kind, g.missed.map((m) => m.why)]),
    [['test', ['timeout']]]
  );
});

test('a source that throws writes nothing and keeps its cursor', async () => {
  let fail = false;
  const flaky: Source = {
    id: 'test.flaky',
    reads: 'Nothing real',
    runs: { everyMinutes: 2 },
    async *read(ctx) {
      yield {
        id: 'test.flaky:1',
        at: NOW.toISOString(),
        seen: NOW.toISOString(),
        source: 'test.flaky',
        kind: 'note',
        handles: [],
        body: { note: 'a harbor note' }
      };
      ctx.cursor(fail ? 'later' : 'first');
      if (fail) throw new Error('the made-up store went away');
    }
  };
  await readSource(flaky, { now: NOW, processors: [] });
  await (await memory()).db.query('delete from events');
  fail = true;
  const r = await readSource(flaky, { now: new Date(NOW.getTime() + DAY), processors: [] });
  assert.deepEqual([r.phase, r.admitted], ['error', 0]);
  assert.deepEqual(await (await memory()).events({ sources: ['test.flaky'] }), []);
  assert.deepEqual(await savedEntry('test.flaky'), {
    cursor: 'first',
    firstRead: NOW.toISOString()
  });
});

test('one unreadable messages database inside a scan writes no gone for messages items', async () => {
  await messagesOn(true);
  addMessage(1, 1, new Date(NOW.getTime() - 2 * DAY), 'Are we still on for the harbor walk');
  addMessage(2, 2, new Date(NOW.getTime() - DAY), 'Bring the tide tables on Sunday please');
  const on = choice({ messages: true }, true);
  await scan(on, {});
  const conversations = (await itemEvents('messages')).filter(
    ({ body: { item } }) =>
      !!item && typeof item === 'object' && !Array.isArray(item) && item.kind === 'conversation'
  );
  assert.equal(conversations.length, 2, 'both conversations are logged');

  // Sam's message is gone from Messages, and WhatsApp's database cannot be opened this time.
  execFileSync('/usr/bin/sqlite3', [CHAT_DB], {
    input:
      'delete from message where ROWID = 2; delete from chat_message_join where message_id = 2;'
  });
  whatsAppUnreadable = true;
  const part = await scan(on, {});
  assert.equal(part.phases.messages, 'partial');
  assert.deepEqual(await goneEvents(), [], "Sam's conversation is not ended by a partial read");
  assert.deepEqual(
    (await readGaps()).map((g) => [g.kind, g.missed]),
    [['messages', [{ part: 'WhatsApp', why: 'unreadable' }]]]
  );
});

test('a messages read whose only unread rows are dated after now is whole, so its bodies may replace the topics', async () => {
  await messagesOn(true);
  addMessage(1, 1, new Date(NOW.getTime() - DAY), 'Choir practice moved to the harbor hall');
  // Dated after the scan's now, as a later pass's message is: it waits for its time.
  addMessage(2, 2, new Date(NOW.getTime() + DAY), 'See you at choir on Thursday');
  const on = choice({ messages: true }, true);

  const whole = await scan(on, {});
  assert.equal(whole.phases.messages, 'done');
  assert.equal(wholeBodies(whole.phases), true);
  assert.deepEqual(await readGaps(), []);

  // A store that cannot be opened is still a gap, so the topics it had are kept; the row dated
  // later is still not one.
  whatsAppUnreadable = true;
  const part = await scan(on, {});
  assert.equal(part.phases.messages, 'partial');
  assert.equal(wholeBodies(part.phases), false);
  assert.deepEqual(
    (await readGaps()).map((g) => [g.kind, g.missed]),
    [['messages', [{ part: 'WhatsApp', why: 'unreadable' }]]]
  );
});

test('the bodies are whole when every source with topic text ended done or skipped; the rest never count', () => {
  // Topics are found on every run with text; only a whole read replaces the old ones
  // (docs/decisions/2026-12-08_topics-on-every-run.md).
  const allDone = Object.fromEntries(SOURCE_KINDS.map((k) => [k, 'done'])) as Record<
    SourceKind,
    Phase
  >;
  assert.equal(wholeBodies(allDone), true);
  assert.equal(wholeBodies({ ...allDone, browser: 'skipped' }), true);
  assert.equal(wholeBodies({ ...allDone, files: 'partial' }), false);
  assert.equal(wholeBodies({ ...allDone, files: 'error' }), false);
  for (const k of TOPIC_SOURCES)
    assert.equal(wholeBodies({ ...allDone, [k]: 'partial' }), false, k);
  // Apps, the system, tools, music and screenshots carry no topic text.
  for (const k of SOURCE_KINDS.filter((k) => !TOPIC_SOURCES.includes(k)))
    assert.equal(wholeBodies({ ...allDone, [k]: 'partial' }), true, k);
  assert.deepEqual(
    SOURCE_KINDS.filter((k) => !TOPIC_SOURCES.includes(k)),
    ['apps', 'system', 'tools', 'screenshots', 'music']
  );
});

test('a finished first read with no rows still sets the first-read time', async () => {
  // As the eval's first pass: 120 days back, before every message, so the read finds none.
  const firstPass = new Date(NOW.getTime() - 120 * DAY);
  addMessage(1, 1, new Date(NOW.getTime() - DAY), 'The harbor walk is on for Sunday');
  await messagesOn(true);
  await scan(choice({ messages: true }, true), {}, firstPass);
  assert.deepEqual(await (await memory()).events({ sources: ['messages'] }), []);
  assert.deepEqual(await firstReadAt('messages'), firstPass);

  // A later read finds the message and keeps the first read's time.
  await scan(choice({ messages: true }, true), {});
  assert.equal((await (await memory()).events({ sources: ['messages'] })).length > 0, true);
  assert.deepEqual(await firstReadAt('messages'), firstPass);
});

test('a read with Messages off is not a first read', async () => {
  await readSource(messagesSource, { now: NOW, processors: [] });
  assert.equal(await firstReadAt('messages'), null);

  await messagesOn(true);
  const on = new Date(NOW.getTime() + DAY);
  await readSource(messagesSource, { now: on, processors: [] });
  assert.deepEqual(await firstReadAt('messages'), on);
});

test('a gap line names the source and why, never the part', () => {
  const line = gapLine({
    kind: 'browser',
    at: NOW.toISOString(),
    missed: [
      { part: '/Users/robin/Library/Application Support/Arc/Profile 2', why: 'denied' },
      { part: 'Profile 3', why: 'denied' },
      { part: 'Robin’s History', why: 'timeout' }
    ]
  });
  assert.equal(
    line,
    'Sites you visit, read in part: some needs your permission; some took too long to read.'
  );
});
