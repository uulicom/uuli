// Invented chat databases big enough to pass every cap: a Messages chat.db and a WhatsApp store
// with one message every few minutes across a year, each to one of 200 invented numbers. Every
// message reads "invented message number N". Used by the funnel's and the core's tests.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DAY = 86_400_000;
const APPLE_EPOCH_S = 978_307_200;
const PEOPLE = 200;

/** Where message `i` of `n` falls: evenly from a year before `now` up to `now`. */
export const bigChatAt = (i: number, n: number, now: Date): Date =>
  new Date(now.getTime() - 365 * DAY + Math.floor((365 * DAY * i) / n));

/** An invented typedstream body, as Messages stores most texts: the class name, then the string. */
function body(text: string): Buffer {
  const head = Buffer.from(
    '040B73747265616D747970656481E803840140848484124E5341747472696275746564537472696E67008484084E534F626A656374008592848484084E53537472696E67019484012B',
    'hex'
  );
  const t = Buffer.from(text);
  return Buffer.concat([head, Buffer.from([t.length]), t, Buffer.alloc(40, 0x86)]);
}

/**
 * A chat.db at `path` with `n` messages, row `i` dated `bigChatAt(i)`, most as attributed bodies.
 * `extra` adds rows after them: a row number, its time and its text.
 */
export function bigChatDb(
  path: string,
  n: number,
  now: Date,
  extra: { row: number; at: Date; text: string }[] = []
): void {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`create table handle (ROWID integer primary key, id text);
create table chat (ROWID integer primary key, chat_identifier text, display_name text, style integer);
create table chat_message_join (chat_id integer, message_id integer, primary key (chat_id, message_id));
create table message (ROWID integer primary key, guid text unique, date integer, is_from_me integer, text text,
  attributedBody blob, handle_id integer, associated_message_type integer default 0,
  item_type integer default 0, thread_originator_guid text);
create index message_idx_date on message(date);`);
  const ih = db.prepare('insert into handle values (?, ?)');
  const ic = db.prepare('insert into chat values (?, ?, null, 45)');
  for (let h = 1; h <= PEOPLE; h++) {
    ih.run(h, `+1555${String(1_000_000 + h)}`);
    ic.run(h, `+1555${String(1_000_000 + h)}`);
  }
  const im = db.prepare('insert into message values (?, ?, ?, ?, ?, ?, ?, 0, 0, null)');
  const ij = db.prepare('insert into chat_message_join values (?, ?)');
  const ns = (d: Date) => BigInt(Math.floor(d.getTime() / 1000) - APPLE_EPOCH_S) * 1_000_000_000n;
  const add = (row: number, at: Date, text: string) => {
    const h = 1 + (row % PEOPLE);
    const plain = row % 10 < 3;
    im.run(row, `g${row}`, ns(at), row % 2, plain ? text : null, plain ? null : body(text), h);
    ij.run(h, row);
  };
  db.exec('begin');
  for (let i = 1; i <= n; i++) add(i, bigChatAt(i, n, now), `invented message number ${i}`);
  for (const x of extra) add(x.row, x.at, x.text);
  db.exec('commit');
  db.close();
}

/** A WhatsApp store at `path` with `n` one-to-one messages, row `i` dated `bigChatAt(i)`. */
export function bigWhatsApp(path: string, n: number, now: Date): void {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`create table ZWACHATSESSION (Z_PK integer primary key, ZCONTACTJID text, ZPARTNERNAME text, ZSESSIONTYPE integer);
create table ZWAGROUPMEMBER (Z_PK integer primary key, ZCONTACTNAME text);
create table ZWAMESSAGE (Z_PK integer primary key, ZMESSAGEDATE real, ZISFROMME integer, ZTEXT text, ZPUSHNAME text,
  ZCHATSESSION integer, ZGROUPMEMBER integer, ZMESSAGETYPE integer);`);
  const is = db.prepare('insert into ZWACHATSESSION values (?, ?, ?, 0)');
  for (let h = 1; h <= PEOPLE; h++)
    is.run(h, `1555${String(2_000_000 + h)}@s.whatsapp.net`, `Invented Person ${h}`);
  const im = db.prepare('insert into ZWAMESSAGE values (?, ?, ?, ?, null, ?, null, 0)');
  db.exec('begin');
  for (let i = 1; i <= n; i++) {
    const at = Math.floor(bigChatAt(i, n, now).getTime() / 1000) - APPLE_EPOCH_S;
    im.run(i, at, i % 2, `invented message number ${i}`, 1 + (i % PEOPLE));
  }
  db.exec('commit');
  db.close();
}
