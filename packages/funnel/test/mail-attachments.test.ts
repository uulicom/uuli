// "Read attachments" (docs/decisions/2026-12-07_uuli-reads-mail-with-a-yes.md): off, the mail
// reader's output is what it was before the switch existed; on, only a PDF or Office file whose
// bytes are that format is decoded, from the mail's own file, and never one in Junk or Trash.
// Invented mail stores in temp homes only; no test reads this Mac's Mail.
import '../../platform/test/mac-fixtures.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { writeMailStore, type MailFixture } from '../../../tools/persona-env/mail-store.ts';
const { readMail, ATTACHED_MAILS_PER_READ } = await import('../src/mail/read.ts');
const { ATTACHMENT_MAX_BYTES, attachmentFormat, mailFiles } = await import('../src/mail/mime.ts');
import { makeDocx, makeOdt, makeXlsx, wordParagraph } from './document-fixtures.ts';
import { makePdf, tempHome } from './helpers.ts';

const me = { name: 'Juno Marsh', address: 'juno@home.example' };
const clinic = { name: 'Fernhill Vets', address: 'desk@fernhill.example' };
const friend = { name: 'Tam Ruiz', address: 'tam@post.example' };
const day = (n: number) => new Date(Date.UTC(2026, 10, 2 + n, 10));

/** The reader's result with each mail's read attachments taken off. */
const withoutText = (r: Awaited<ReturnType<typeof readMail>>) =>
  r.ok ? { ...r, messages: r.messages.map(({ attached: _, ...m }) => m) } : r;

test('off: no attachment is decoded and the result is the same as on, less the text', async () => {
  const { home, cleanup } = tempHome();
  try {
    writeMailStore(home, [
      {
        from: clinic,
        to: [me],
        subject: 'Booster reminder',
        at: day(0),
        text: 'Details attached.',
        attachments: [{ name: 'booster.pdf', bytes: makePdf(['Booster for Pip on 14 January']) }]
      },
      { from: friend, to: [me], subject: 'Hello', at: day(1), text: 'No files here.' }
    ]);
    const off = await readMail(home, {});
    assert.ok(off.ok);
    assert.ok(
      off.messages.every((m) => !('attached' in m)),
      'off, nothing is read'
    );
    const on = await readMail(home, { attachments: true });
    assert.ok(on.ok);
    assert.deepEqual(on.messages[0].attached, [
      { name: 'booster.pdf', text: 'Booster for Pip on 14 January' }
    ]);
    assert.deepEqual(withoutText(on), off, 'the mail itself reads the same either way');
  } finally {
    cleanup();
  }
});

test('on: PDF, Word, OpenDocument and Excel text; a picture or another file stays named', async () => {
  const { home, cleanup } = tempHome();
  try {
    writeMailStore(home, [
      {
        from: friend,
        to: [me],
        subject: 'Trip papers',
        at: day(0),
        text: 'Everything for the trip.',
        attachments: [
          { name: 'route.docx', bytes: makeDocx(wordParagraph('Ferry leaves the north pier')) },
          { name: 'kit.odt', bytes: makeOdt('Pack the blue tent') },
          { name: 'costs.xlsx', bytes: makeXlsx([{ name: 'Costs', rows: [['Ferry', 31]] }]) },
          // A picture is never decoded, whatever its bytes hold.
          { name: 'pier.jpg', bytes: makePdf(['hidden words in a picture']) },
          'notes.txt'
        ]
      }
    ]);
    const r = await readMail(home, { attachments: true });
    assert.ok(r.ok);
    const [trip] = r.messages;
    assert.deepEqual(trip.attachments, [
      'route.docx',
      'kit.odt',
      'costs.xlsx',
      'pier.jpg',
      'notes.txt'
    ]);
    assert.deepEqual(
      trip.attached?.map((a) => a.name),
      ['route.docx', 'kit.odt', 'costs.xlsx']
    );
    assert.match(trip.attached![0].text, /north pier/);
    assert.match(trip.attached![1].text, /blue tent/);
    assert.match(trip.attached![2].text, /Ferry \| 31/);
    assert.ok(!JSON.stringify(r).includes('hidden words'), 'the picture was never opened');
  } finally {
    cleanup();
  }
});

test('never Junk or Trash, never with headers only, never past the size cap', async () => {
  const { home, cleanup } = tempHome();
  const pdf = (words: string) => ({ name: 'a.pdf', bytes: makePdf([words]) });
  try {
    writeMailStore(home, [
      {
        from: friend,
        to: [me],
        subject: 'Prize',
        at: day(0),
        text: 'Claim',
        box: 'Junk',
        attachments: [pdf('junk words')]
      },
      {
        from: friend,
        to: [me],
        subject: 'Old',
        at: day(1),
        text: 'Gone',
        box: 'Trash',
        attachments: [pdf('trash words')]
      },
      {
        from: friend,
        to: [me],
        subject: 'Kept',
        at: day(2),
        text: 'Here',
        attachments: [pdf('inbox words')]
      }
    ]);
    const r = await readMail(home, { attachments: true });
    assert.ok(r.ok);
    const all = JSON.stringify(r);
    assert.ok(!/junk words|trash words/.test(all));
    assert.match(all, /inbox words/);
    const head = await readMail(home, { attachments: true, headersOnly: true });
    assert.ok(head.ok && head.messages.every((m) => !m.attached), 'the scan reads headers only');
  } finally {
    cleanup();
  }
  // A file over the cap is named only: its part is never decoded.
  const big = Buffer.concat([
    Buffer.from('%PDF-1.4\n'),
    Buffer.alloc(ATTACHMENT_MAX_BYTES + 10, 32)
  ]);
  const raw = Buffer.from(
    'Content-Type: multipart/mixed; boundary="b"\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nHi\r\n' +
      `--b\r\nContent-Type: application/pdf; name="big.pdf"\r\nContent-Disposition: attachment; filename="big.pdf"\r\nContent-Transfer-Encoding: base64\r\n\r\n${big.toString('base64')}\r\n--b--\r\n`
  );
  assert.deepEqual(mailFiles(raw), []);
});

test('one read opens the newest mails with files first, up to its cap', async () => {
  const { home, cleanup } = tempHome();
  try {
    const mails: MailFixture[] = Array.from({ length: ATTACHED_MAILS_PER_READ + 3 }, (_, i) => ({
      from: friend,
      to: [me],
      subject: `Week ${i}`,
      at: day(i),
      text: 'Sheet attached.',
      attachments: [{ name: `week-${i}.pdf`, bytes: makePdf([`Rota for week ${i}`]) }]
    }));
    writeMailStore(home, mails);
    const r = await readMail(home, { attachments: true });
    assert.ok(r.ok);
    const read = r.messages.filter((m) => m.attached).map((m) => m.subject);
    assert.equal(read.length, ATTACHED_MAILS_PER_READ);
    assert.deepEqual(read.at(-1), `Week ${ATTACHED_MAILS_PER_READ + 2}`);
    assert.ok(!read.includes('Week 0'), 'the oldest past the cap stay named only');
  } finally {
    cleanup();
  }
});

/** A small seeded random source, so a failure can be run again. */
function seeded(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

test('property: a part is decoded only when its name is a format Uuli reads and its bytes are that format', () => {
  const rand = seeded(20261209);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)];
  const exts = [
    'pdf',
    'docx',
    'xlsx',
    'odt',
    'rtf',
    'doc',
    'jpg',
    'png',
    'heic',
    'key',
    'zip',
    'txt',
    ''
  ];
  const heads = ['%PDF-1.7\n', 'PK\x03\x04', '{\\rtf1 ', '\xff\xd8\xff', 'GIF89a', 'plain words '];
  for (let i = 0; i < 300; i++) {
    const n = 1 + Math.floor(rand() * 4);
    const parts = Array.from({ length: n }, (_, j) => {
      const ext = pick(exts);
      const name = `file-${i}-${j}${ext ? `.${pick([ext, ext.toUpperCase()])}` : ''}`;
      const bytes = Buffer.concat([
        Buffer.from(pick(heads), 'latin1'),
        Buffer.from(`body ${i} ${j}`)
      ]);
      return { name, bytes };
    });
    const raw = Buffer.from(
      'Content-Type: multipart/mixed; boundary="q"\r\n\r\n--q\r\nContent-Type: text/plain\r\n\r\nHi\r\n' +
        parts
          .map(
            (p) =>
              `--q\r\nContent-Type: application/octet-stream; name="${p.name}"\r\nContent-Disposition: attachment; filename="${p.name}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${p.bytes.toString('base64')}\r\n`
          )
          .join('') +
        '--q--\r\n'
    );
    const expected = parts
      .filter((p) => {
        const format = attachmentFormat(p.name);
        if (!format) return false;
        const magic = {
          pdf: '%PDF-',
          docx: 'PK\x03\x04',
          xlsx: 'PK\x03\x04',
          odt: 'PK\x03\x04',
          rtf: '{\\rtf'
        }[format];
        return p.bytes.subarray(0, magic.length).toString('latin1') === magic;
      })
      .map((p) => p.name);
    assert.deepEqual(
      mailFiles(raw).map((f) => f.name),
      expected,
      `case ${i}: ${parts.map((p) => p.name).join(', ')}`
    );
  }
});
