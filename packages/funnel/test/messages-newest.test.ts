// A long chat history is read newest first, so its recent days are never crowded out: on an
// invented chat.db of 300,000 messages across a year, a read capped at 100,000 rows oldest first
// reached none of the last 90 days. Every message is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import {
  BATCH_ROWS,
  IMESSAGE_DB,
  readDown,
  readIMessage,
  readWhatsApp,
  WHATSAPP_DB,
  type Msg,
  type ReadOptions,
  type ReadResult
} from '../src/messages/read.ts';
import { busiest, PER_APP_CONVERSATIONS, TOP_CONVERSATIONS } from '../src/scanners/messages.ts';
import { bigChatAt, bigChatDb, bigWhatsApp } from './big-chat.ts';
import { notMac, tempHome } from './helpers.ts';

const DAY = 86_400_000;
const N = 300_000;
const NOW = new Date();
const RECENT = new Date(NOW.getTime() - 90 * DAY);
/** How many of the invented rows fall in the last 90 days. */
const inRecent = (n: number) =>
  Array.from({ length: n }, (_, i) => bigChatAt(i + 1, n, NOW)).filter((d) => d >= RECENT).length;

const skip = notMac('Messages');

test(
  'a first read of 300,000 messages oldest first, capped at 100,000, reaches none of the last 90 days',
  { skip },
  async () => {
    const { home, cleanup } = tempHome();
    try {
      bigChatDb(join(home, IMESSAGE_DB), N, NOW);
      const r = await readIMessage(home, {
        since: new Date(NOW.getTime() - 365 * DAY),
        limit: 100_000,
        until: NOW
      });
      assert.ok(r.ok);
      assert.equal(r.messages.length, 100_000);
      assert.equal(r.messages.filter((m) => new Date(m.at) >= RECENT).length, 0);
    } finally {
      cleanup();
    }
  }
);

test('read newest first in batches, the last 90 days come back whole', { skip }, async () => {
  const { home, cleanup } = tempHome();
  try {
    bigChatDb(join(home, IMESSAGE_DB), N, NOW);
    const limits: number[] = [];
    const read = (o: ReadOptions) => {
      limits.push(o.limit ?? 0);
      return readIMessage(home, o);
    };
    const r = await readDown(read, { since: RECENT, until: NOW });
    assert.equal(r.failed, undefined);
    assert.ok(r.complete);
    assert.equal(r.messages.length, inRecent(N));
    assert.equal(r.top, N);
    assert.ok(new Set(r.messages.map((m) => m.id)).size === r.messages.length, 'each row once');
    assert.ok(limits.every((l) => l <= BATCH_ROWS));
    assert.ok(limits.length >= Math.ceil(inRecent(N) / BATCH_ROWS));

    // Then further back, below where it began, at most 100,000 rows a read: no row between is
    // skipped and none read twice.
    const seen = new Set(r.messages.map((m) => m.id));
    let below = r.top + 1;
    for (let reads = 0; ; reads++) {
      assert.ok(reads < 5);
      const b = await readDown(
        read,
        { since: new Date(NOW.getTime() - 365 * DAY), before: RECENT, below, until: NOW },
        { max: 100_000 }
      );
      for (const m of b.messages) {
        assert.ok(!seen.has(m.id), `${m.id} read twice`);
        seen.add(m.id);
      }
      if (b.complete) break;
      assert.ok(b.low !== null);
      below = b.low;
    }
    const year = new Date(NOW.getTime() - 365 * DAY);
    const all = Array.from({ length: N }, (_, i) => bigChatAt(i + 1, N, NOW)).filter(
      (d) => d >= year
    ).length;
    assert.equal(seen.size, all);
  } finally {
    cleanup();
  }
});

test('a batch that fails keeps what the batches above it read, and says where they stopped', async () => {
  // An invented store of 50 rows, one a day, read 20 at a time; the third query fails.
  const rows = Array.from({ length: 50 }, (_, i) => ({
    id: i + 1,
    at: new Date(NOW.getTime() - (50 - i) * DAY)
  }));
  let calls = 0;
  const read = async (o: ReadOptions): Promise<ReadResult> => {
    calls++;
    if (calls === 3) return { ok: false, reason: 'other' };
    const picked = rows
      .filter((r) => r.id < (o.below ?? Infinity) && (!o.since || r.at >= o.since))
      .sort((a, b) => b.id - a.id)
      .slice(0, o.limit);
    const messages = picked.map((r): Msg => ({
      app: 'Messages',
      id: `imessage:${r.id}`,
      at: r.at.toISOString(),
      fromMe: false,
      conversation: '+15550100100',
      group: false,
      text: `invented message number ${r.id}`
    }));
    const ids = picked.map((r) => r.id);
    return {
      ok: true,
      messages,
      held: [],
      last: ids.length ? Math.max(...ids) : 0,
      ...(ids.length ? { low: Math.min(...ids) } : {}),
      count: ids.length
    };
  };
  const r = await readDown(read, {}, { batch: 20 });
  assert.equal(r.failed, 'other');
  assert.equal(r.complete, false);
  assert.equal(r.messages.length, 40);
  assert.deepEqual([r.top, r.low], [50, 11]);
});

test(
  'rows above a cursor are read whatever their date, so moving the cursor skips none',
  { skip },
  async () => {
    const { home, cleanup } = tempHome();
    try {
      // Row 101 came in after the cursor at 100 but is dated two years back (an old thread synced).
      bigChatDb(join(home, IMESSAGE_DB), 100, NOW, [
        { row: 101, at: new Date(NOW.getTime() - 730 * DAY), text: 'An old thread, synced late' }
      ]);
      const r = await readDown((o) => readIMessage(home, o), {
        since: RECENT,
        until: NOW,
        orAfter: 100
      });
      assert.ok(r.messages.some((m) => m.id === 'imessage:101'));
      assert.equal(r.messages.length, inRecent(100) + 1);
    } finally {
      cleanup();
    }
  }
);

test(
  "WhatsApp's recent days come back whole past its old cap of 40,000",
  { skip: notMac('WhatsApp') },
  async () => {
    const { home, cleanup } = tempHome();
    try {
      const n = 200_000;
      bigWhatsApp(join(home, WHATSAPP_DB), n, NOW);
      const old = await readWhatsApp(home, {
        since: new Date(NOW.getTime() - 365 * DAY),
        limit: 40_000,
        until: NOW
      });
      assert.ok(old.ok);
      assert.equal(old.messages.filter((m) => new Date(m.at) >= RECENT).length, 0);
      const r = await readDown((o) => readWhatsApp(home, o), { since: RECENT, until: NOW });
      assert.ok(r.complete);
      assert.equal(r.messages.length, inRecent(n));
    } finally {
      cleanup();
    }
  }
);

test('the busiest conversations keep a share for each app', () => {
  const msg = (app: string, conversation: string, i: number): Msg => ({
    app,
    id: `${app}:${conversation}:${i}`,
    at: NOW.toISOString(),
    fromMe: false,
    conversation,
    group: false,
    text: 'invented'
  });
  // 30 chatty WhatsApp threads, then 8 quieter Messages threads.
  const messages = [
    ...Array.from({ length: 30 }, (_, c) =>
      Array.from({ length: 100 + c }, (_, i) => msg('WhatsApp', `wa${c}`, i))
    ).flat(),
    ...Array.from({ length: 8 }, (_, c) =>
      Array.from({ length: 10 + c }, (_, i) => msg('Messages', `im${c}`, i))
    ).flat()
  ];
  const kept = busiest(messages);
  const apps = kept.map(([, ms]) => ms[0].app);
  assert.equal(apps.filter((a) => a === 'WhatsApp').length, TOP_CONVERSATIONS);
  assert.equal(apps.filter((a) => a === 'Messages').length, PER_APP_CONVERSATIONS);
  // The Messages ones are its busiest, and the list stays busiest first.
  assert.deepEqual(
    kept.filter(([, ms]) => ms[0].app === 'Messages').map(([k]) => k),
    ['Messages|im7', 'Messages|im6', 'Messages|im5', 'Messages|im4', 'Messages|im3']
  );
  const sizes = kept.map(([, ms]) => ms.length);
  assert.deepEqual(
    sizes,
    [...sizes].sort((a, b) => b - a)
  );
});
