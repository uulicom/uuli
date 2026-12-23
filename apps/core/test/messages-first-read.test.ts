// The messages source reads a long history newest first: a first read takes the last 90 days
// whole, and later reads reach back to a year below where it began, so no row between is skipped
// and none is read twice. How each chat app and Contacts went is noted for the screens. Every
// message and number is invented.
import '../../../packages/platform/test/mac-fixtures.ts';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Missed, ReadContext, UuliEvent } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';
import { bigChatAt, bigChatDb } from '../../../packages/funnel/test/big-chat.ts';

const dir = useThrowawayHome('messages-first-read', { tmp: true });

const { memory } = await import('@uuli/memory');
const { IMESSAGE_DB, WHATSAPP_DB } = await import('@uuli/funnel');
const { messagesSource, RECENT_DAYS } = await import('#lib/server/sources/messages.ts');
const { chatReads, chatReadNotes } = await import('#lib/server/sources/chat-reads.ts');

const DAY = 86_400_000;
const NOW = new Date();
const YEAR = new Date(NOW.getTime() - 365 * DAY);
const RECENT = new Date(NOW.getTime() - RECENT_DAYS * DAY);

let homes = 0;
function newHome(): string {
  const home = join(dir, `home-${++homes}`);
  mkdirSync(home, { recursive: true });
  return home;
}

/** One read of the source as the core makes it, with what it said. */
async function readOnce(home: string, since: string | undefined, from?: Date) {
  let cursor = since;
  const missed: Missed[] = [];
  const ctx: ReadContext = {
    home,
    folders: [],
    now: NOW,
    switches: { messages: true },
    cursor: (next) => void (cursor = next),
    log: () => {},
    missed: (part, why) => void missed.push({ part, why })
  };
  const events: UuliEvent[] = [];
  const rows = from
    ? messagesSource.readFrom(ctx, since, from, () => {})
    : messagesSource.read(ctx, since);
  for await (const e of rows) if (e.kind === 'message') events.push(e);
  return { events, cursor, missed };
}

const rowOf = (e: UuliEvent) => Number(e.id.split(':').at(-1));

test('a first read of 300,000 messages takes the last 90 days whole, then reaches back to a year', async () => {
  const home = newHome();
  const n = 300_000;
  bigChatDb(join(home, IMESSAGE_DB), n, NOW);
  const dates = Array.from({ length: n }, (_, i) => bigChatAt(i + 1, n, NOW));
  const recent = dates.filter((d) => d >= RECENT).length;
  const year = dates.filter((d) => d >= YEAR).length;

  const first = await readOnce(home, undefined);
  assert.equal(first.events.length, recent, 'every message of the last 90 days');
  assert.ok(first.events.every((e) => e.at >= RECENT.toISOString()));
  assert.deepEqual(first.missed, []);
  const saved = JSON.parse(first.cursor ?? '{}');
  assert.equal(saved.imessage, n);
  assert.deepEqual(saved.back.imessage, { row: n + 1, before: RECENT.toISOString() });

  // Later reads go on below, at most 100,000 rows each, until the year is read.
  const seen = new Set(first.events.map((e) => e.id));
  let cursor = first.cursor;
  for (let reads = 0; JSON.parse(cursor ?? '{}').back; reads++) {
    assert.ok(reads < 3);
    const next = await readOnce(home, cursor);
    assert.ok(next.events.length <= 100_000);
    for (const e of next.events) {
      assert.ok(!seen.has(e.id), `${e.id} read twice`);
      seen.add(e.id);
    }
    cursor = next.cursor;
  }
  assert.equal(seen.size, year, 'no row between is skipped');
  assert.equal(JSON.parse(cursor ?? '{}').imessage, n);

  // A row the first read left for later is not one the cursor passed.
  const older = [...seen].map((id) => Number(id.split(':').at(-1))).sort((a, b) => a - b)[0];
  const event = { id: `messages:imessage:${older}`, at: dates[older - 1].toISOString() };
  assert.equal(messagesSource.passed(first.cursor ?? '', event as UuliEvent), false);
  assert.equal(messagesSource.passed(cursor ?? '', event as UuliEvent), true);
});

test('a look-back read reads rows above the cursor whatever their date, and moves the cursor over them', async () => {
  const home = newHome();
  bigChatDb(join(home, IMESSAGE_DB), 100, NOW, [
    { row: 101, at: new Date(NOW.getTime() - 200 * DAY), text: 'An old thread, synced late' },
    { row: 102, at: new Date(NOW.getTime() - DAY), text: 'Lunch on the pier at one?' }
  ]);
  const r = await readOnce(home, JSON.stringify({ imessage: 100 }), RECENT);
  assert.ok(r.events.some((e) => rowOf(e) === 101));
  assert.ok(r.events.some((e) => rowOf(e) === 102));
  assert.equal(JSON.parse(r.cursor ?? '{}').imessage, 102);
});

test('one chat app refused while another reads is said, and so is Contacts with no cards', async () => {
  const home = newHome();
  bigChatDb(join(home, IMESSAGE_DB), 50, NOW);
  // WhatsApp's store is there but cannot be opened.
  mkdirSync(join(home, WHATSAPP_DB, '..'), { recursive: true });
  writeFileSync(join(home, WHATSAPP_DB), 'not a database');
  // An address book folder with no card in it.
  mkdirSync(join(home, 'Library', 'Application Support', 'AddressBook'), { recursive: true });
  const r = await readOnce(home, undefined);
  assert.ok(r.events.length > 0);
  assert.deepEqual(r.missed, [{ part: 'whatsapp', why: 'unreadable' }]);
  const reads = await chatReads();
  assert.equal(reads.apps.Messages?.state, 'read');
  assert.equal(reads.apps.WhatsApp?.state, 'unreadable');
  assert.equal(reads.contacts?.state, 'empty');
  assert.deepEqual(chatReadNotes(reads, NOW), [
    "WhatsApp couldn't be read on the last try.",
    'Contacts on this Mac holds no cards, so Messages chats show numbers, not names.'
  ]);
  await (await memory()).setSetting('chat-reads', { apps: {} });
});

test('the notes say a refusal, an app that gave nothing, and one far behind the other', () => {
  const at = NOW.toISOString();
  const day = (n: number) => new Date(NOW.getTime() - n * DAY).toISOString();
  assert.deepEqual(
    chatReadNotes(
      {
        apps: { Messages: { state: 'denied', at }, WhatsApp: { state: 'read', newest: day(1), at } }
      },
      NOW
    ),
    ["Messages couldn't be read: it needs Full Disk Access."]
  );
  assert.deepEqual(
    chatReadNotes(
      {
        apps: { Messages: { state: 'read', at }, WhatsApp: { state: 'read', newest: day(1), at } }
      },
      NOW
    ),
    ['Messages gave no messages to read.']
  );
  const behind = chatReadNotes(
    {
      apps: {
        Messages: { state: 'read', newest: day(120), at },
        WhatsApp: { state: 'read', newest: day(1), at }
      }
    },
    NOW
  );
  assert.equal(behind.length, 1);
  assert.match(behind[0], /^Messages read only up to .+\.$/);
  // An app not on this Mac, and all read and current, say nothing.
  assert.deepEqual(
    chatReadNotes(
      {
        apps: {
          Messages: { state: 'read', newest: day(2), at },
          WhatsApp: { state: 'missing', at }
        }
      },
      NOW
    ),
    []
  );
});
