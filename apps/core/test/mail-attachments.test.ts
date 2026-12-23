// "Read attachments" under Mail (docs/decisions/2026-12-07_uuli-reads-mail-with-a-yes.md): off,
// the mail source logs what it logged before the switch existed; on, each PDF or Office file's text
// is its own event, guarded at the door apart from its mail, and kept as passages titled
// "Attachment to mail from <who>: <name>", other people's words, never the user's own. A code holds
// the file before memory keeps it. An invented person's Mail store only.
import '../../../packages/platform/test/mac-fixtures.ts';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { AccessChoice } from '@uuli/contract';
import { writeMailStore, type MailFixture } from '../../../tools/persona-env/mail-store.ts';
import { makePdf } from '../../../packages/funnel/test/helpers.ts';
import { emptyMemory, useThrowawayHome } from './home.ts';
import { ownAxes } from './fake-embed.ts';

const dir = useThrowawayHome('mail-attachments', { scan: true, closeMemory: true });
const home = join(dir, 'home');

const { memory } = await import('@uuli/memory');
const { readSource } = await import('../src/lib/server/sources/read.ts');
const { mailSource } = await import('../src/lib/server/sources/mail.ts');
const { passagesOfMessages } = await import('../src/lib/server/processors/passages.ts');
const { passagesOfAttachments } = await import('../src/lib/server/processors/attachments.ts');
const { nextDeep } = await import('../src/lib/switches.ts');
before(async () => (await import('@uuli/models')).useEmbedder(ownAxes()));
after(async () => (await import('@uuli/models')).useEmbedder(null));

// The two processors that keep mail: its messages and its files.
const processors = [passagesOfMessages, passagesOfAttachments];

const NOW = new Date();
const daysBack = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
const me = { name: 'Odile Brack', address: 'odile@home.example' };
const garage = { name: 'Kestrel Garage', address: 'desk@kestrel.example' };
const sister = { name: 'Wynn Brack', address: 'wynn@post.example' };

const MAILS: MailFixture[] = [
  {
    from: garage,
    to: [me],
    subject: 'Your service quote',
    at: daysBack(3),
    text: 'The quote is attached.',
    attachments: [
      {
        name: 'quote.pdf',
        bytes: makePdf(['Front brake pads and discs, 212 pounds, ready Thursday'])
      },
      'car.jpg'
    ]
  },
  {
    from: sister,
    to: [me],
    subject: 'Plans',
    at: daysBack(2),
    text: 'Two files for you.',
    attachments: [
      { name: 'allotment.pdf', bytes: makePdf(['Plot 14 rota for the allotment society']) },
      { name: 'login.pdf', bytes: makePdf(['Your verification code is 552901']) }
    ]
  },
  {
    from: me,
    to: [sister],
    subject: 'Seating',
    at: daysBack(1),
    text: 'Here is the plan.',
    box: 'Sent',
    attachments: [{ name: 'seats.pdf', bytes: makePdf(['Table three seats Wynn beside Ma']) }]
  }
];

const access = (mail: boolean, attachments: boolean): AccessChoice => ({
  sources: { mail },
  folders: [],
  agent: { cli: 'claude' },
  liveReads: true,
  deep: nextDeep(undefined, {
    documents: false,
    searches: false,
    fullDisk: true,
    mail,
    mailAttachments: attachments
  })
});

async function logged() {
  return (await memory()).events({ sources: ['mail'] });
}

async function passages() {
  return (
    await (
      await memory()
    ).db.query<{
      id: string;
      kind: string;
      title: string;
      text: string;
      from_me: boolean | null;
      who: string | null;
    }>(`select id, kind, title, text, from_me, who from passages where source = 'mail' order by id`)
  ).rows;
}

describe('Read attachments, its own yes under Mail', () => {
  test('it needs Mail: on without Mail stays off', () => {
    assert.equal(nextDeep(undefined, { mailAttachments: true }).mailAttachments, false);
    assert.equal(nextDeep(undefined, { mail: true, mailAttachments: true }).mailAttachments, true);
    const on = nextDeep(undefined, { mail: true, mailAttachments: true });
    assert.equal(nextDeep(on, { mail: false }).mailAttachments, false, 'Mail off turns it off');
    assert.equal(nextDeep(undefined, {}).mailAttachments, false, 'off until turned on');
  });

  test('off: only the mails are logged, as before, and no file is kept', async () => {
    await emptyMemory();
    writeMailStore(home, MAILS);
    await (await memory()).setSetting('access', access(true, false));
    await readSource(mailSource, { now: NOW, processors });
    const events = await logged();
    assert.deepEqual(
      events.map((e) => e.kind),
      ['message', 'message', 'message']
    );
    assert.ok((await passages()).every((p) => p.kind === 'message'));
  });

  test('on: each file is a guarded passage, never the user own words; login examples are included', async () => {
    await emptyMemory();
    writeMailStore(home, MAILS);
    await (await memory()).setSetting('access', access(true, true));
    await readSource(mailSource, { now: NOW, processors });
    const files = (await passages()).filter((p) => p.kind === 'doc');
    assert.deepEqual(
      files.map((p) => p.title),
      [
        'Attachment to mail from Kestrel Garage: quote.pdf (Your service quote)',
        'Attachment to mail from Wynn Brack: allotment.pdf (Plans)',
        'Attachment to mail from Wynn Brack: login.pdf (Plans)',
        'Attachment to mail to Wynn Brack: seats.pdf (Seating)'
      ],
      'only the picture is excluded'
    );
    assert.match(files[0].text, /212 pounds, ready Thursday/);
    assert.equal(files[0].from_me, false);
    assert.equal(files[0].who, 'Kestrel Garage');
    assert.equal(files[3].from_me, null, 'a file on mail the user sent is still not their words');
    assert.ok(files.some((p) => /552901/.test(p.text)));
    // The files' text leaves no trace in the mails' own events.
    const mails = (await logged()).filter((e) => e.kind === 'message');
    assert.ok(!JSON.stringify(mails).includes('brake pads'));
  });

  test('turned off between the read and the run, nothing is kept', async () => {
    await emptyMemory();
    writeMailStore(home, MAILS);
    const mem = await memory();
    await mem.setSetting('access', access(true, true));
    const { runProcessors } = await import('../src/lib/server/processors/run.ts');
    await readSource(mailSource, { now: NOW, processors: [] });
    await mem.setSetting('access', access(true, false));
    await runProcessors([passagesOfAttachments], { now: NOW });
    assert.ok(!(await passages()).some((p) => p.kind === 'doc'));
  });
});
