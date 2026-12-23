// Apple Mail, read from an invented person's Mail store in a temp home (the same writer the
// environment creator uses). No test reads this Mac's Mail.
import '../../platform/test/mac-fixtures.ts';
import assert from 'node:assert/strict';
import { chmodSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { writeMailStore, type MailFixture } from '../../../tools/persona-env/mail-store.ts';
const { readMail, boxOf, emlxTail, neverRead, isSent, newestMailRow } =
  await import('../src/mail/read.ts');
const { decodeWords, emlxMessage, htmlToText, parseMail, trimQuoted } =
  await import('../src/mail/mime.ts');
const { mailScanner } = await import('../src/scanners/mail.ts');
const { ScanSkipped } = await import('../src/types.ts');
import { ctxFor, NO_CHMOD_DENY, tempHome } from './helpers.ts';

const me = { name: 'Wren Okafor', address: 'wren@home.example' };
const tutor = { name: 'Dana Pike', address: 'dana.pike@college.example' };
const friend = { name: 'Ollie Brandt', address: 'ollie@post.example' };
const shop = { name: 'Lantern Books', address: 'orders@lantern.example' };
const day = (n: number, h = 9) => new Date(Date.UTC(2026, 10, 10 + n, h));

const MAILS: MailFixture[] = [
  {
    from: tutor,
    to: [me],
    subject: 'Pottery evening class: glaze homework',
    at: day(0),
    text: 'Hi all,\nPlease bring three test tiles glazed in your chosen colour.\nThe homework is due Thursday 19 November.\n\nDana',
    quoting: { who: 'Wren Okafor', text: 'Do we need our own glaze?' }
  },
  {
    from: shop,
    to: [me],
    subject: 'Your receipt from Lantern Books',
    at: day(1),
    html: '<html><head><style>p{color:red}</style></head><body><h1>Thank you</h1><p>Order 4471: <b>The Quiet Orchard</b>, £14.50.</p><ul><li>Paid by card</li></ul><blockquote>old text</blockquote></body></html>',
    list: true,
    attachments: ['receipt-4471.pdf']
  },
  {
    from: friend,
    to: [me],
    subject: 'That café I told you about',
    at: day(2),
    text: 'Try Moss & Kettle on Harbour Row, the cardamom buns are worth the queue.\n-- \nOllie\nSent from my phone'
  },
  {
    from: me,
    to: [friend],
    subject: 'Re: That café',
    at: day(2, 18),
    text: 'Going Saturday, thanks!',
    box: 'Sent'
  },
  {
    from: friend,
    to: [me],
    subject: 'You won a prize',
    at: day(3),
    text: 'Claim now',
    box: 'Junk'
  },
  { from: friend, to: [me], subject: 'Old thread', at: day(3), text: 'Deleted', box: 'Trash' }
];

test('a mail store reads as messages: sender, subject, text, sent mail as the user own', async () => {
  const { home, cleanup } = tempHome();
  try {
    writeMailStore(home, MAILS);
    const r = await readMail(home, {});
    assert.ok(r.ok);
    assert.equal(r.last, 6, 'Junk and Trash rows still move the cursor');
    const [course, receipt, cafe, sent] = r.messages;
    assert.equal(r.messages.length, 4, 'Junk and Trash are never read');
    assert.equal(course.id, 'mail:1');
    assert.equal(course.app, 'Mail');
    assert.equal(course.sender, 'Dana Pike');
    assert.equal(course.conversation, 'dana.pike@college.example');
    assert.equal(course.subject, 'Pottery evening class: glaze homework');
    assert.match(course.text, /due Thursday 19 November/);
    assert.doesNotMatch(course.text, /our own glaze|wrote:/, 'the quoted mail is left out');
    assert.equal(receipt.bulk, true);
    assert.equal(receipt.sender, undefined, 'a shop names no person');
    assert.equal(receipt.conversationName, 'Lantern Books');
    assert.deepEqual(receipt.attachments, ['receipt-4471.pdf']);
    assert.match(receipt.text, /The Quiet Orchard , £14.50/);
    assert.doesNotMatch(receipt.text, /color|old text/);
    assert.equal(cafe.subject, 'That café I told you about');
    assert.doesNotMatch(cafe.text, /Sent from my phone/, 'the signature is left out');
    assert.equal(sent.fromMe, true);
    assert.equal(
      sent.conversation,
      'ollie@post.example',
      "a sent mail's conversation is who it went to"
    );
    assert.equal(sent.sender, undefined);
  } finally {
    cleanup();
  }
});

test('each received mail says how it reached the user: To, only copied, or a list or Bcc', async () => {
  const { home, cleanup } = tempHome();
  const choir = { name: 'Harbour Choir altos', address: 'altos@harbourchoir.example' };
  const keeper = { name: 'Ines Varga', address: 'ines@harbourchoir.example' };
  try {
    writeMailStore(home, [
      // Sent once, so the reader knows the user's own address.
      { from: me, to: [friend], subject: 'Hello', at: day(0), text: 'Hi', box: 'Sent' },
      { from: friend, to: [me], subject: 'Just you', at: day(1), text: 'Lunch Friday?' },
      {
        from: keeper,
        to: [choir],
        subject: 'Altos: learn bars 30 to 48',
        at: day(2),
        text: 'Please learn bars 30 to 48 by Tuesday.'
      },
      {
        from: keeper,
        to: [friend],
        cc: [me],
        subject: 'Robes',
        at: day(3),
        text: 'Ollie, could you collect the robes by Saturday?'
      },
      {
        from: keeper,
        to: [me, friend],
        subject: 'Both of you',
        at: day(4),
        text: 'Could you both stay after to stack chairs?'
      }
    ]);
    const r = await readMail(home, {});
    assert.ok(r.ok);
    const by = new Map(r.messages.map((m) => [m.subject, m]));
    assert.equal(by.get('Hello')?.addressed, undefined, 'a sent mail is the user own');
    assert.deepEqual([by.get('Just you')?.addressed, by.get('Just you')?.group], ['to', false]);
    assert.deepEqual(
      [
        by.get('Altos: learn bars 30 to 48')?.addressed,
        by.get('Altos: learn bars 30 to 48')?.group
      ],
      ['none', true]
    );
    assert.deepEqual([by.get('Robes')?.addressed, by.get('Robes')?.group], ['cc', true]);
    assert.deepEqual(
      [by.get('Both of you')?.addressed, by.get('Both of you')?.group],
      ['to', true]
    );
  } finally {
    cleanup();
  }
});

test('mail reads after a cursor, by rows, from a date, and holds what is dated later', async () => {
  const { home, cleanup } = tempHome();
  try {
    writeMailStore(home, MAILS);
    const after = await readMail(home, { after: 2 });
    assert.ok(after.ok);
    assert.deepEqual(
      after.messages.map((m) => m.id),
      ['mail:3', 'mail:4']
    );
    const rows = await readMail(home, { rows: [1] });
    assert.ok(rows.ok);
    assert.deepEqual(
      rows.messages.map((m) => m.id),
      ['mail:1']
    );
    const held = await readMail(home, { until: day(1, 12) });
    assert.ok(held.ok);
    assert.deepEqual(
      held.messages.map((m) => m.id),
      ['mail:1', 'mail:2']
    );
    assert.deepEqual(
      held.held.map((h) => h.row),
      [3, 4]
    );
    const since = await readMail(home, { since: day(2) });
    assert.ok(since.ok);
    assert.deepEqual(
      since.messages.map((m) => m.id),
      ['mail:3', 'mail:4']
    );
    assert.equal(await newestMailRow(home), 6);
  } finally {
    cleanup();
  }
});

test("a mail's file is found under its thousands' folder", async () => {
  assert.deepEqual(emlxTail(12345), ['Data', '2', '1', 'Messages']);
  assert.deepEqual(emlxTail(7), ['Data', 'Messages']);
  const { home, cleanup } = tempHome();
  try {
    writeMailStore(home, MAILS.slice(0, 1), 12345);
    const r = await readMail(home, {});
    assert.ok(r.ok);
    assert.match(r.messages[0].text, /three test tiles/);
  } finally {
    cleanup();
  }
});

test(
  'no Mail on this Mac reads as missing; a refused folder as denied',
  { skip: NO_CHMOD_DENY },
  async () => {
    const { home, cleanup } = tempHome();
    try {
      const none = await readMail(home, {});
      assert.deepEqual(none, { ok: false, reason: 'missing' });
      writeMailStore(home, MAILS);
      const dir = join(home, 'Library/Mail');
      chmodSync(dir, 0o000);
      try {
        const refused = await readMail(home, {});
        assert.deepEqual(refused, { ok: false, reason: 'denied' });
      } finally {
        chmodSync(dir, 0o755);
      }
    } finally {
      cleanup();
    }
  }
);

test('mailboxes: Junk, Trash and Drafts are never read; Sent is the user own', () => {
  assert.deepEqual(boxOf('imap://ACC/%5BGmail%5D/Sent%20Mail'), {
    account: 'ACC',
    path: ['[Gmail]', 'Sent Mail']
  });
  for (const url of [
    'imap://a/Junk',
    'imap://a/%5BGmail%5D/Trash',
    'ews://a/Deleted%20Items',
    'imap://a/Drafts',
    'imap://a/Spam'
  ])
    assert.equal(neverRead(url), true, url);
  assert.equal(neverRead('imap://a/INBOX'), false);
  assert.equal(isSent('imap://a/Sent%20Messages'), true);
  assert.equal(isSent('imap://a/INBOX'), false);
});

test('MIME: encoded words, an emlx wrapper, HTML as text, quoted replies trimmed', () => {
  assert.equal(decodeWords('=?utf-8?B?Q2Fmw6k=?= =?utf-8?Q?_au_lait?='), 'Café au lait');
  assert.equal(decodeWords('=?iso-8859-1?Q?Gr=FC=DFe?='), 'Grüße');
  const raw = Buffer.from('Subject: hi\r\n\r\nbody');
  assert.equal(
    emlxMessage(
      Buffer.concat([Buffer.from(`${raw.length}\n`), raw, Buffer.from('<plist/>')])
    ).toString(),
    raw.toString()
  );
  assert.equal(
    htmlToText('<p>One&nbsp;&amp; two</p><ul><li>a</li><li>b</li></ul>'),
    'One & two\n- a\n- b'
  );
  assert.equal(
    trimQuoted('Sounds good.\n\nOn Tue, 10 Nov 2026, Sam wrote:\n> are you in?'),
    'Sounds good.'
  );
  assert.equal(trimQuoted('Yes\n-----Original Message-----\nFrom: x'), 'Yes');
  assert.equal(trimQuoted('Yes\nFrom: Sam <s@x.example>\nSent: Monday\nold'), 'Yes');
  const latin = Buffer.concat([
    Buffer.from(
      'Content-Type: text/plain; charset=iso-8859-1\r\nContent-Transfer-Encoding: 8bit\r\n\r\n'
    ),
    Buffer.from([0x63, 0x61, 0x66, 0xe9])
  ]);
  assert.equal(parseMail(latin).text, 'café');
  const bulk = parseMail(Buffer.from('Precedence: bulk\r\n\r\nNews'));
  assert.equal(bulk.bulk, true);
});

test('MIME: a crafted mail with endless parts and no boundary end stays bounded', () => {
  const parts = Array.from(
    { length: 1000 },
    () => '--x\r\nContent-Type: text/plain\r\n\r\nhi\r\n'
  ).join('');
  const raw = Buffer.from(`Content-Type: multipart/mixed; boundary=x\r\n\r\n${parts}`);
  const r = parseMail(raw);
  assert.ok(r.text.length < 1000);
});

test('the mail scanner: skipped while off; counts and people from headers when on', async () => {
  const { home, cleanup } = tempHome();
  try {
    writeMailStore(home, MAILS);
    const now = day(5);
    await assert.rejects(
      mailScanner.run(ctxFor(home, [], now)),
      (e) => e instanceof ScanSkipped && /Mail is off/.test(e.message)
    );
    const items = await mailScanner.run(ctxFor(home, [], now, { mail: true }));
    const app = items.find((i) => i.kind === 'mail-app');
    assert.equal(app?.facts?.mails, 4);
    assert.equal(app?.facts?.bulk, 1);
    assert.equal(app?.facts?.sent, 1);
    const people = items.filter((i) => i.kind === 'conversation').map((i) => i.key);
    assert.ok(people.includes('ollie@post.example'));
    assert.ok(!people.includes('orders@lantern.example'), 'a shop is no person');
    for (const i of items) assert.equal(i.source, 'mail');
    const bodies = items.filter((i) => i.body);
    assert.ok(
      bodies.every((i) => i.label === 'Mail message'),
      'a topic body names only Mail'
    );
  } finally {
    cleanup();
  }
});
