import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, writeFileSync } from 'node:fs';
import { ownAxes } from './fake-embed.ts';
import type { Msg } from '@uuli/funnel';
import type { AccessChoice } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';
import { bigChatDb } from '../../../packages/funnel/test/big-chat.ts';

const home = join(
  useThrowawayHome('live-list', { scan: true, tmp: true, closeMemory: true }),
  'home'
);
const batches: { text: string; before: string[] }[] = [];
mock.module('#lib/server/watch/sort.ts', {
  exports: {
    sortWithAgent: async (_agent: unknown, inputs: { msg: Msg; before: Msg[] }[]) =>
      new Map(
        inputs.map(({ msg, before }) => {
          batches.push({ text: msg.text, before: before.map((m) => m.text) });
          return [msg, { keep: true, kind: 'ask', for: 'you', sure: true, quote: msg.text }];
        })
      )
  }
});
const { memory } = await import('@uuli/memory');
const { IMESSAGE_DB, NOTIFICATIONS_DB, ENVELOPE_INDEX, MAIL_DIR } = await import('@uuli/funnel');
const { changedInboxes, inboxStamps } = await import('#lib/server/watch/inbox.ts');
const { listEvents, listUpdated } = await import('#lib/server/watch/list-events.ts');
const { sweepNow, checkInboxes } = await import('#lib/server/watch/sweep.ts');
const active = { on: true, aiSort: true, pausedUntil: null };
const access = {
  sources: {},
  folders: [],
  deep: {
    messages: true,
    mail: true,
    fullDisk: false,
    documents: false,
    searches: false,
    aiPrompts: false
  }
} satisfies AccessChoice;
test('list updates carry a wake-up only and stop on disconnect', async () => {
  const abort = new AbortController();
  const reader = listEvents(abort.signal).body!.getReader();
  await reader.read();
  listUpdated();
  assert.equal(new TextDecoder().decode((await reader.read()).value), 'data: refresh\n\n');
  abort.abort();
  listUpdated();
  assert.ok((await reader.read()).done);
});
test(
  'only an enabled, changed inbox wakes up, including journal-only changes',
  { skip: process.platform !== 'darwin' },
  async () => {
    const folder = join(home, 'stamps');
    const mail = join(folder, MAIL_DIR, 'V10', ENVELOPE_INDEX);
    const alerts = join(folder, NOTIFICATIONS_DB + '-wal');
    for (const file of [mail, alerts]) mkdirSync(dirname(file), { recursive: true });
    const before = await inboxStamps(folder, active, access);
    writeFileSync(alerts, 'new');
    const next = await inboxStamps(folder, active, access);
    assert.deepEqual(changedInboxes(before, next), ['messages']);
    assert.deepEqual(changedInboxes(next, next), []);
    writeFileSync(mail, 'new');
    assert.deepEqual(changedInboxes(next, await inboxStamps(folder, active, access)), ['mail']);
    assert.deepEqual(await inboxStamps(null, active, access), {});
    assert.deepEqual(
      await inboxStamps(folder, { ...active, pausedUntil: new Date(0).toISOString() }, access),
      {}
    );
    assert.deepEqual(await inboxStamps(folder, { ...active, on: false }, access), {});
    assert.deepEqual(await inboxStamps(folder, active, { sources: {}, folders: [] }), {});
  }
);
test(
  'texts and Slack alerts reach the list between sweeps with separate context',
  { skip: process.platform !== 'darwin', timeout: 30000 },
  async () => {
    const { useEmbedder } = await import('@uuli/models');
    useEmbedder(ownAxes());
    const path = join(home, IMESSAGE_DB);
    bigChatDb(path, 0, new Date());
    const mem = await memory();
    await mem.setSetting('watch', active);
    await mem.setSetting('access', { sources: {}, folders: [], deep: { messages: true } });
    assert.ok(await sweepNow());
    await mem.setSetting('access', {
      sources: {},
      folders: [],
      deep: { messages: true },
      agent: { cli: 'claude' }
    });
    const db = new DatabaseSync(path);
    try {
      db.exec('pragma journal_mode=WAL');
      const insert = (id: number, text: string) => {
        db.prepare(
          'insert into message (rowid,guid,date,is_from_me,text,handle_id) values(?,?,?,0,?,1)'
        ).run(id, 'g' + id, (Date.now() - 978307200000) * 1e6, text);
        db.prepare('insert into chat_message_join values(1,?)').run(id);
      };
      const first = 'Can you collect the books?';
      insert(1, first);
      await Promise.all([checkInboxes(), checkInboxes()]);
      assert.equal(batches.length, 1);
      assert.equal((await mem.db.query('select id from keepers')).rows.length, 1);
      await checkInboxes();
      assert.equal(batches.length, 1);
      insert(2, 'Could you bring the bag too?');
      await checkInboxes();
      assert.deepEqual(batches[1]?.before, [first]);
      const slack = 'Can you confirm the meeting room?';
      const notifications = join(home, NOTIFICATIONS_DB);
      mkdirSync(dirname(notifications), { recursive: true });
      const alerts = new DatabaseSync(notifications);
      try {
        alerts.exec(`create table app (app_id integer primary key, identifier text);
          create table record (rec_id integer primary key, app_id integer, delivered_date real, data blob);
          insert into app values(1,'com.tinyspeck.slackmacgap');`);
        const plist =
          Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>req</key><dict>
          <key>titl</key><string>Robin Fictional</string><key>body</key><string>${slack}</string></dict></dict></plist>`);
        alerts
          .prepare('insert into record values(1,1,?,?)')
          .run(Date.now() / 1000 - 978307200, plist);
      } finally {
        alerts.close();
      }
      const abort = new AbortController();
      const stream = listEvents(abort.signal).body!.getReader();
      try {
        await stream.read();
        await checkInboxes();
        assert.deepEqual(batches[2], { text: slack, before: [] });
        assert.equal(
          (await mem.db.query("select id from keepers where app='Slack'")).rows.length,
          1
        );
        assert.equal(new TextDecoder().decode((await stream.read()).value), 'data: refresh\n\n');
      } finally {
        abort.abort();
      }
      await mem.setSetting('watch', { ...active, pausedUntil: '9999-01-01T00:00:00.000Z' });
      insert(3, 'This must stay private.');
      await checkInboxes();
      assert.equal(batches.length, 3);
    } finally {
      db.close();
      useEmbedder(null);
    }
  }
);
