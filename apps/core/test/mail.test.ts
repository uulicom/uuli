// Apple Mail with its own yes (docs/decisions/2026-12-07_uuli-reads-mail-with-a-yes.md): nothing
// read while "Mail" is off; on, each mail kept as a passage, guarded first, the user's sent mail as
// their own words; a chat's search_mail answers fenced, with its ledger row first; turned off and on
// again, the time it was off is never read. An invented person's Mail store only.
import '../../../packages/platform/test/mac-fixtures.ts';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { AccessChoice } from '@uuli/contract';
import { writeMailStore, type MailFixture } from '../../../tools/persona-env/mail-store.ts';
import { useThrowawayHome } from './home.ts';
import { ownAxes } from './fake-embed.ts';

const dir = useThrowawayHome('mail', { scan: true, closeMemory: true });
const home = join(dir, 'home');

const { memory } = await import('@uuli/memory');
const { readSource } = await import('../src/lib/server/sources/read.ts');
const { mailSource } = await import('../src/lib/server/sources/mail.ts');
const { PROCESSORS } = await import('../src/lib/server/processors/index.ts');
const { setReads } = await import('../src/lib/server/watch/sweep.ts');
const { handleLocalMcp } = await import('../src/lib/server/live/server.ts');
const { closeTurn, liveTools, openTurn } = await import('../src/lib/server/live/turn.ts');
before(async () => (await import('@uuli/models')).useEmbedder(ownAxes()));
after(async () => (await import('@uuli/models')).useEmbedder(null));

const NOW = new Date();
const daysBack = (n: number, h = 0) => new Date(NOW.getTime() - n * 86_400_000 + h * 3_600_000);
const me = { name: 'Iris Vale', address: 'iris@home.example' };
const tutor = { name: 'Tomas Reed', address: 'tomas.reed@college.example' };
const friend = { name: 'Bea Lund', address: 'bea@post.example' };

const MAILS: MailFixture[] = [
  {
    from: tutor,
    to: [me],
    subject: 'Ceramics week 4: homework',
    at: daysBack(3),
    text: 'Please glaze two bowls for next session. The homework is due on the twelfth, before class.'
  },
  {
    from: { name: 'Quayside Tickets', address: 'no-reply@quayside.example' },
    to: [me],
    subject: 'Your sign-in code',
    at: daysBack(2),
    text: 'Your verification code is 482913. It expires in 10 minutes.'
  },
  {
    from: { name: 'Pebble Weekly', address: 'news@pebble.example' },
    to: [me],
    subject: 'Ten walks for winter',
    at: daysBack(2, 1),
    text: 'Please reply by Friday to join our walking club.',
    list: true,
    attachments: ['walk-map.pdf']
  },
  {
    from: me,
    to: [friend],
    subject: 'Saturday',
    at: daysBack(1),
    text: 'I can bring the flask.',
    box: 'Sent'
  }
];

const deep = (mail: boolean): AccessChoice['deep'] => ({
  documents: false,
  searches: false,
  aiPrompts: false,
  fullDisk: true,
  mail
});
const access = (mail: boolean): AccessChoice => ({
  aiReadsText: true,
  sources: { mail },
  folders: [],
  agent: { cli: 'claude' },
  liveReads: true,
  deep: deep(mail)
});

async function passages() {
  return (
    await (
      await memory()
    ).db.query<{
      id: string;
      source: string;
      title: string;
      text: string;
      from_me: boolean;
      who: string | null;
    }>(
      `select id, source, title, text, from_me, who from passages where source = 'mail' order by id`
    )
  ).rows;
}

describe('a mail as the list reads it', () => {
  const base = {
    app: 'Mail',
    id: 'mail:9',
    at: NOW.toISOString(),
    fromMe: false,
    conversation: 'tomas.reed@college.example',
    group: false
  };
  test('its subject, then its text as written: no sentence is picked by its words', async () => {
    const { mailAsLine } = await import('../src/lib/server/watch/mail-line.ts');
    const line = mailAsLine({
      ...base,
      subject: 'Week 4: homework',
      text: 'Hello all,\n\nThanks for a great session tonight. Please glaze two bowls.\n\nTomas'
    });
    assert.equal(
      line.text,
      'Week 4: homework\nHello all,\n\nThanks for a great session tonight. Please glaze two bowls.\n\nTomas'
    );
  });
  test('a mail with no subject is its text; a chat line is untouched', async () => {
    const { mailAsLine } = await import('../src/lib/server/watch/mail-line.ts');
    assert.equal(
      mailAsLine({ ...base, text: 'Start with episode 4 tonight, it is great.' }).text,
      'Start with episode 4 tonight, it is great.'
    );
    const chat = { ...base, app: 'Messages', text: 'see you tonight' };
    assert.equal(mailAsLine(chat), chat);
  });
});

test('a mail’s head says how much of it Uuli holds and sends, from what it kept', async () => {
  const { mailHeld } = await import('../src/lib/server/live/known.ts');
  assert.equal(mailHeld('x'.repeat(300), 0), 'Uuli holds the whole mail, 300 characters');
  assert.equal(
    mailHeld('x'.repeat(3_412), 2),
    'Uuli holds the whole mail, 3,412 characters; the first 2,000 here; 2 attachments, named only, not read'
  );
  assert.equal(
    mailHeld('x'.repeat(4_000), 0),
    'Uuli holds its first 4,000 characters only; the first 2,000 here'
  );
});

describe('Mail with its own yes', () => {
  test('off: nothing is opened or logged', async () => {
    writeMailStore(home, MAILS);
    await (await memory()).setSetting('access', access(false));
    const r = await readSource(mailSource, { now: NOW, processors: PROCESSORS });
    assert.equal(r.admitted, 0);
    assert.equal((await passages()).length, 0);
    assert.equal(liveTools(access(false))?.mail, undefined, 'no search_mail while off');
  });

  test('on: each mail is a passage, guarded; codes are included; sent mail is the user own', async () => {
    await (await memory()).setSetting('access', access(true));
    const r = await readSource(mailSource, { now: NOW, processors: PROCESSORS });
    assert.equal(r.phase, 'done');
    const rows = await passages();
    assert.deepEqual(
      rows.map((p) => p.id),
      ['msg:mail:1', 'msg:mail:2', 'msg:mail:3', 'msg:mail:4']
    );
    const [course, , news, sent] = rows;
    assert.equal(course.title, 'Mail from Tomas Reed: Ceramics week 4: homework');
    assert.match(course.text, /due on the twelfth/);
    assert.equal(course.who, 'Tomas Reed');
    assert.equal(course.from_me, false);
    assert.equal(news.who, 'Pebble Weekly');
    assert.equal(sent.from_me, true);
    assert.equal(sent.title, 'Mail to Bea Lund: Saturday');
    // A newsletter names no person and asks nothing of the user.
    const people = await (
      await memory()
    ).db.query<{ label: string }>(
      `select label from nodes where type = 'entity' and facts->>'kind' = 'person'`
    );
    assert.ok(
      people.rows.some((t) => t.label === 'Tomas Reed'),
      'the tutor is a person'
    );
    assert.ok(!people.rows.some((t) => /Pebble/.test(t.label)));
    const keepers = await (await memory()).db.query<{ title: string }>(`select title from keepers`);
    assert.ok(!keepers.rows.some((k) => /walking club/i.test(k.title)));
  });

  test('a chat searches mail by words and sender, fenced, with its ledger row first', async () => {
    const a = access(true);
    await (await memory()).setSetting('access', a);
    await (await memory()).db.query('delete from egress');
    const turn = openTurn({ agent: { cli: 'claude' }, access: a, firstLine: 7, now: NOW })!;
    assert.equal(turn.tools.mail, true);
    const rpc = async (method: string, params?: Record<string, unknown>) =>
      (await (
        await handleLocalMcp(
          new Request('http://127.0.0.1/mcp/local', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              accept: 'application/json, text/event-stream',
              authorization: `Bearer ${turn.token}`,
              'mcp-protocol-version': '2025-06-18'
            },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params && { params }) })
          })
        )
      ).json()) as {
        result: { tools?: { name: string }[]; content?: { text: string }[] };
      };
    const names = (await rpc('tools/list')).result.tools!.map((t) => t.name);
    assert.ok(names.includes('search_mail'));
    assert.ok(!names.includes('search_messages'), 'Messages is off: its tool is not offered');
    const search = async (args: Record<string, string>) =>
      (await rpc('tools/call', { name: 'search_mail', arguments: args })).result
        .content!.map((c) => c.text)
        .join('\n');
    const text = await search({ words: 'homework', from: 'Reed' });
    // The head says how much of the mail Uuli holds, so the AI never implies there is more.
    assert.match(text, /Uuli holds the whole mail, \d+ characters/);
    assert.doesNotMatch(text, /attachment/);
    const walks = await search({ words: 'walking' });
    assert.match(walks, /1 attachment, named only, not read/);
    closeTurn(turn);
    assert.match(text, /\[7\]/);
    assert.match(text, /<their_words_[0-9a-f]{24}>[^<]*due on the twelfth/);
    assert.match(text, /Ceramics week 4/);
    const rows = await (await memory()).egress({ limit: 5 });
    assert.equal(rows.length, 2, 'one row a search');
    assert.equal(rows[0].purpose, 'live:search_mail');
  });

  test('turned off and on again, mail that came while it was off is never read', async () => {
    await setReads({ mail: false });
    writeMailStore(home, [
      ...MAILS,
      {
        from: friend,
        to: [me],
        subject: 'While you were away',
        at: daysBack(0, -1),
        text: 'A note about the allotment shed.'
      }
    ]);
    await readSource(mailSource, { now: NOW, processors: PROCESSORS });
    await setReads({ mail: true });
    await readSource(mailSource, { now: NOW, processors: PROCESSORS });
    assert.ok(!(await passages()).some((p) => /allotment/.test(p.text)));
  });
});
