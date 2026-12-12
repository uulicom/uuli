// An invented person's Apple Mail, in the layout Mail keeps on a Mac: the `Envelope Index` (only
// the tables and columns Uuli's reader uses) and one `.emlx` file per mail beside its mailbox.
// Used by the environment creator (`build.ts`) and the tests, so what a persona's Mac holds is
// what the tests prove Uuli reads. Invented content only (hard rule 7).
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface MailPerson {
  name: string;
  address: string;
}

export interface MailFixture {
  /** Who sent it; for a mail in Sent, the person themselves. */
  from: MailPerson;
  to: MailPerson[];
  /** Copied: Mail's recipient kind 1 and a Cc header. */
  cc?: MailPerson[];
  subject: string;
  at: Date;
  /** The plain text part. */
  text?: string;
  /** An HTML part: alone, or beside `text` as the alternative. */
  html?: string;
  /** Where it sits. Junk and Trash are written so a test can see they are never read. */
  box?: 'INBOX' | 'Sent' | 'Junk' | 'Trash' | 'Archive';
  /** Sent to a list: a newsletter or a shop's mail (List-Unsubscribe and List-Id headers). */
  list?: boolean;
  /**
   * Attachments: a file name alone gets a few stand-in bytes; `{ name, bytes }` is a real file
   * (`build.ts` lays out a PDF or an Office file from invented text), typed by its extension.
   */
  attachments?: (string | MailFile)[];
  /** The mail this one answers, quoted under the reply as a mail app does. */
  quoting?: { who: string; text: string };
}

/** A real attached file: its name and its bytes. */
export interface MailFile {
  name: string;
  bytes: Buffer;
}

/** An attachment's MIME type, from its name's extension. */
function typeOf(name: string): string {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  const office = 'application/vnd.openxmlformats-officedocument';
  const types: Record<string, string> = {
    pdf: 'application/pdf',
    docx: `${office}.wordprocessingml.document`,
    xlsx: `${office}.spreadsheetml.sheet`,
    rtf: 'application/rtf',
    txt: 'text/plain',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png'
  };
  return types[ext] ?? 'application/octet-stream';
}

/** Where Mail keeps its index, under the home. */
export const MAIL_VERSION_DIR = 'Library/Mail/V10';
const ACCOUNT = '5E1C0A7B-0D4F-4F2A-9C61-3B8E5D2A1F00';
const STORE = '9A2B7C4D-1E3F-4A5B-8C6D-7E8F9A0B1C2D';

const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
const pad = (n: number) => String(n).padStart(2, '0');

/** A date as a mail header writes it, in UTC. */
function mailDate(d: Date): string {
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec'
  ];
  return `${days[d.getUTCDay()]}, ${d.getUTCDate()} ${months[d.getUTCMonth()]} ${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} +0000`;
}

/** A header value with non-ASCII letters, as an encoded word. */
const word = (s: string) =>
  /^[\x20-\x7e]*$/.test(s) ? s : `=?utf-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`;
const who = (p: MailPerson) => `${word(p.name)} <${p.address}>`;

/** Text as quoted-printable, so a test reads it back through the decoder. */
function qp(s: string): string {
  return Buffer.from(s, 'utf8')
    .toString('latin1')
    .split('\n')
    .map((line) =>
      [...line]
        .map((c) => {
          const code = c.charCodeAt(0);
          return code > 126 || c === '='
            ? `=${code.toString(16).toUpperCase().padStart(2, '0')}`
            : c;
        })
        .join('')
    )
    .join('\r\n');
}

/** One mail as its RFC 822 bytes. */
export function mailBytes(m: MailFixture, row: number): string {
  const quoted = m.quoting
    ? `\n\nOn ${mailDate(new Date(m.at.getTime() - 86_400_000))}, ${m.quoting.who} wrote:\n${m.quoting.text
        .split('\n')
        .map((l) => `> ${l}`)
        .join('\n')}`
    : '';
  const head = [
    `From: ${who(m.from)}`,
    `To: ${m.to.map(who).join(', ')}`,
    ...(m.cc?.length ? [`Cc: ${m.cc.map(who).join(', ')}`] : []),
    `Subject: ${word(m.subject)}`,
    `Date: ${mailDate(m.at)}`,
    `Message-Id: <${row}.invented@mail.example>`,
    'MIME-Version: 1.0',
    ...(m.list
      ? [
          `List-Unsubscribe: <https://${m.from.address.split('@')[1]}/unsubscribe>`,
          `List-Id: <news.${m.from.address.split('@')[1]}>`
        ]
      : [])
  ];
  const textPart = (text: string) =>
    `Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n${qp(text + quoted)}\r\n`;
  const htmlPart = (html: string) =>
    `Content-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from(html, 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n')}\r\n`;
  let body: string;
  if (m.html && m.text) {
    const b = `alt-${row}`;
    body = `Content-Type: multipart/alternative; boundary="${b}"\r\n\r\n--${b}\r\n${textPart(m.text)}--${b}\r\n${htmlPart(m.html)}--${b}--\r\n`;
  } else if (m.html) body = htmlPart(m.html);
  else body = textPart(m.text ?? '');
  if (m.attachments?.length) {
    const b = `mix-${row}`;
    const files = m.attachments
      .map((a) => {
        // A name alone is written as it always was, so the tests' mails keep their bytes.
        const [name, type, base64] =
          typeof a === 'string'
            ? [a, 'application/pdf', Buffer.from('%PDF-1.4 invented').toString('base64')]
            : [a.name, typeOf(a.name), a.bytes.toString('base64').replace(/.{76}/g, '$&\r\n')];
        return `--${b}\r\nContent-Type: ${type}; name="${name}"\r\nContent-Disposition: attachment; filename="${name}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${base64}\r\n`;
      })
      .join('');
    body = `Content-Type: multipart/mixed; boundary="${b}"\r\n\r\n--${b}\r\n${body}${files}--${b}--\r\n`;
  }
  return `${head.join('\r\n')}\r\n${body}`;
}

/** The folders under a mailbox where Mail files row `row`: thousands' digits reversed. */
function dataDir(row: number): string[] {
  const k = Math.floor(row / 1000);
  return ['Data', ...(k > 0 ? String(k).split('').reverse() : []), 'Messages'];
}

/**
 * Writes the person's Mail under `home`: the index and every mail's `.emlx`. Rows are numbered
 * from `firstRow` (default 1) in the order given, as Mail numbers them as they arrive.
 */
export function writeMailStore(home: string, mails: MailFixture[], firstRow = 1): void {
  const root = join(home, MAIL_VERSION_DIR);
  // Written whole each time, as a fresh store.
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, 'MailData'), { recursive: true });
  const boxes = ['INBOX', 'Sent', 'Junk', 'Trash', 'Archive'] as const;
  const sql = [
    `create table mailboxes (ROWID integer primary key, url text);
create table addresses (ROWID integer primary key, address text, comment text);
create table subjects (ROWID integer primary key, subject text);
create table messages (ROWID integer primary key, message_id integer, sender integer, subject integer,
  date_sent integer, date_received integer, mailbox integer, flags integer default 0, read integer default 1,
  deleted integer default 0, conversation_id integer);
create table recipients (ROWID integer primary key, message integer, address integer, type integer, position integer);`,
    ...boxes.map(
      (b, i) => `insert into mailboxes values (${i + 1}, ${q(`imap://${ACCOUNT}/${b}`)});`
    )
  ];
  const addresses = new Map<string, number>();
  const addressOf = (p: MailPerson) => {
    let id = addresses.get(p.address);
    if (!id) {
      id = addresses.size + 1;
      addresses.set(p.address, id);
      sql.push(`insert into addresses values (${id}, ${q(p.address)}, ${q(p.name)});`);
    }
    return id;
  };
  let recipient = 0;
  mails.forEach((m, i) => {
    const row = firstRow + i;
    const box = boxes.indexOf(m.box ?? 'INBOX') + 1;
    const seconds = Math.floor(m.at.getTime() / 1000);
    sql.push(
      `insert into subjects values (${row}, ${q(m.subject)});`,
      `insert into messages (ROWID, message_id, sender, subject, date_sent, date_received, mailbox, conversation_id)
         values (${row}, ${row}, ${addressOf(m.from)}, ${row}, ${seconds}, ${seconds}, ${box}, ${row});`,
      // Mail's recipient kinds: 0 for To, 1 for Cc.
      ...[...m.to.map((p) => [p, 0] as const), ...(m.cc ?? []).map((p) => [p, 1] as const)].map(
        ([p, type], position) =>
          `insert into recipients values (${++recipient}, ${row}, ${addressOf(p)}, ${type}, ${position});`
      )
    );
    const raw = Buffer.from(mailBytes(m, row), 'utf8');
    const dir = join(root, ACCOUNT, `${m.box ?? 'INBOX'}.mbox`, STORE, ...dataDir(row));
    mkdirSync(dir, { recursive: true });
    const plist =
      '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>flags</key><integer>8590195713</integer></dict></plist>\n';
    writeFileSync(
      join(dir, `${row}.emlx`),
      Buffer.concat([Buffer.from(`${raw.length}\n`), raw, Buffer.from(plist)])
    );
  });
  const db = new DatabaseSync(join(root, 'MailData', 'Envelope Index'));
  try {
    db.exec(sql.join('\n'));
  } finally {
    db.close();
  }
}
