// A message dated after a read's end is held, not lost: the read moves past its row, names it as
// held, and a later read of the held rows returns it once its time comes. Every message is
// invented.
import '../../platform/test/mac-fixtures.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
const { readWhatsApp, WHATSAPP_DB } = await import('../src/messages/read.ts');
import { tempHome } from './helpers.ts';

const DAY = 86_400_000;
const appleSeconds = (d: Date) => Math.floor(d.getTime() / 1000) - 978_307_200;
/** The time WhatsApp gives back for `d`: whole seconds. */
const whole = (d: Date) => new Date(Math.floor(d.getTime() / 1000) * 1000).toISOString();

test("a row dated after the read's end is held, then read once its time comes", async () => {
  const { home, cleanup } = tempHome();
  try {
    // Numbered by thread, not by date, as a chat app can: row 1 is dated after row 2.
    const end = new Date(Date.now() - 10 * DAY);
    const later = new Date(end.getTime() + 3 * DAY);
    const earlier = new Date(end.getTime() - 3 * DAY);
    const db = join(home, WHATSAPP_DB);
    mkdirSync(dirname(db), { recursive: true });
    execFileSync('/usr/bin/sqlite3', [db], {
      input: `create table ZWACHATSESSION (Z_PK integer primary key, ZCONTACTJID text, ZPARTNERNAME text, ZSESSIONTYPE integer);
create table ZWAGROUPMEMBER (Z_PK integer primary key, ZCONTACTNAME text);
create table ZWAMESSAGE (Z_PK integer primary key, ZMESSAGEDATE real, ZISFROMME integer, ZTEXT text, ZPUSHNAME text,
  ZCHATSESSION integer, ZGROUPMEMBER integer, ZMESSAGETYPE integer);
insert into ZWACHATSESSION values (1, '15550100100@s.whatsapp.net', 'Robin Fictional', 0);
insert into ZWACHATSESSION values (2, '15550100200@s.whatsapp.net', 'Kit Invented', 0);
insert into ZWAMESSAGE values (1, ${appleSeconds(later)}, 0, 'The ferry tickets are in the blue folder', null, 1, null, 0);
insert into ZWAMESSAGE values (2, ${appleSeconds(earlier)}, 0, 'Lunch on the pier at one?', null, 2, null, 0);`
    });

    const first = await readWhatsApp(home, { until: end });
    assert.ok(first.ok);
    assert.deepEqual(
      first.messages.map((m) => m.id),
      ['whatsapp:2']
    );
    // The cursor moves past both rows; row 1 waits beside it for its time.
    assert.equal(first.last, 2);
    assert.deepEqual(first.held, [{ row: 1, at: whole(later) }]);

    // Its time not yet come: still held.
    const early = await readWhatsApp(home, { rows: [1], until: new Date(later.getTime() - DAY) });
    assert.ok(early.ok);
    assert.deepEqual(early.messages, []);
    assert.deepEqual(early.held, [{ row: 1, at: whole(later) }]);

    const due = await readWhatsApp(home, { rows: [1], until: new Date(later.getTime() + DAY) });
    assert.ok(due.ok);
    assert.deepEqual(
      due.messages.map((m) => [m.id, m.text]),
      [['whatsapp:1', 'The ferry tickets are in the blue folder']]
    );
    assert.deepEqual(due.held, []);
  } finally {
    cleanup();
  }
});
