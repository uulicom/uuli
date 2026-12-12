// Privacy one thing at a time (docs/decisions/2026-12-07_held-never-missing.md): "Keep private"
// holds one line, name, page or site on every way out and nothing near it; "Forget" takes a line
// Uuli worked out off every screen and keeps it off after the next run, with Undo; a page or a
// whole site loses its visits, text, log events and Memory items and stays out of later reads;
// and a folder set to "titles and dates only" keeps no text and is never opened by a chat. Every
// person, page and file here is invented.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { AccessChoice, ClaimId, Day, RawItem, UuliEvent } from '@uuli/contract';
import { useEmbedder } from '@uuli/models';
import { ownAxes } from './fake-embed.ts';
import { emptyMemory, useThrowawayHome } from './home.ts';

const dir = useThrowawayHome('item-privacy', { scan: true, closeMemory: true });
const home = join(dir, 'home');

const { memory } = await import('@uuli/memory');
const { apply } = await import('#lib/server/truth/apply.ts');
const { claimByHandle, claimById, toldUuli, undoChange } =
  await import('#lib/server/truth/bind.ts');
const { formFindings } = await import('#lib/server/truth/findings.ts');
const { nodesNow } = await import('#lib/server/nodes-now.ts');
const marks = await import('#lib/server/item-marks.ts');
const privacy = await import('#lib/server/item-privacy.ts');
const { tracesDir } = await import('#lib/server/chat/debug.ts');
const { admit } = await import('#lib/server/core/door.ts');
const { setTitlesOnly, folderModes } = await import('#lib/server/folder-modes.ts');
const { readFile, listFolder } = await import('#lib/server/live/files.ts');
const { searchFiles } = await import('#lib/server/live/search.ts');

before(() => useEmbedder(ownAxes()));
after(() => useEmbedder(null));
beforeEach(() => emptyMemory());

const NOW = new Date();

/** A finding of Uuli's about one thing, as the reveal forms it. */
async function finding(text: string, about: string): Promise<{ id: ClaimId; handle: string }> {
  const [handle] = await formFindings(
    'uuli.reveal',
    [
      {
        text,
        about: [about],
        confidence: 'medium',
        receipts: [{ source: 'messages', detail: 'a line' }],
        bucket: 'people'
      }
    ],
    NOW
  );
  const c = await claimByHandle(handle!);
  return { id: c!.id, handle: handle! };
}

async function sql(text: string, params: unknown[] = []) {
  return (await memory()).db.query(text, params);
}

describe('forgotten pages and sites', () => {
  test('a page or site is forgotten by hash: its address, its title on its site, the site', () => {
    const kept = new Set([marks.hashed('site:clinicnotes.example')]);
    assert.equal(marks.forgottenIn(kept, { host: 'www.help.clinicnotes.example' }), true);
    assert.equal(marks.forgottenIn(kept, { url: 'https://clinicnotes.example/a' }), true);
    assert.equal(marks.forgottenIn(kept, { host: 'notclinicnotes.example' }), false);
    const page = new Set([marks.hashed('page:tidepools.example|low tide table')]);
    assert.equal(
      marks.forgottenIn(page, { host: 'tidepools.example', title: 'Low tide table.' }),
      true
    );
    assert.equal(
      marks.forgottenIn(page, { host: 'tidepools.example', title: 'High tide table' }),
      false
    );
  });
});

test('Memory shows a dated correction now and the original only after its window', async () => {
  const original = 'The rehearsal starts at six.';
  const corrected = 'The rehearsal starts at five today.';
  const { id } = await finding(original, 'activity:rehearsal');
  const claim = await claimById(id);
  assert.ok(claim);
  const node = { id: 'o:rehearsal', type: 'observation', label: original };
  await sql(`insert into nodes (id, type, label, facts) values ($1, $2, $3, $4)`, [
    node.id,
    node.type,
    original,
    JSON.stringify({ claim: id })
  ]);
  const { chatFix } = await import('#lib/server/truth/bind.ts');
  const { dayOf, addDays, dayBounds } = await import('@uuli/contract');
  const today = dayOf(NOW);
  await chatFix(
    corrected,
    [{ target: { kind: 'claim', claim }, tag: { lines: [1], kind: 'claim' } }],
    { words: corrected, holds: { until: today }, now: NOW }
  );
  assert.equal((await nodesNow([node], NOW))[0].label, corrected);
  assert.equal((await nodesNow([node], dayBounds(addDays(today, 1)).from))[0].label, original);
});

test('an open Memory summary follows the deadline of its linked task and keeps its earlier wording', async () => {
  const label = 'The repair is due Thursday and the till drawer is sticking.';
  const node = { id: 'o:repair', type: 'observation', label, open: true };
  const { id } = await finding(label, 'item:repair');
  await sql('insert into nodes (id, type, label, facts) values ($1, $2, $3, $4)', [
    node.id,
    node.type,
    label,
    JSON.stringify({ claim: id, open: true })
  ]);
  await sql(
    "insert into keepers (id, kind, title) values ('repair', 'ask', 'Return bike'), ('other', 'ask', 'Return keys')"
  );
  const { apply, undo } = await import('#lib/server/truth/apply.ts');
  const after = new Date(NOW.getTime() + 1000);
  const setDue = (item: string, day: Day, at: Date) =>
    apply(
      'test',
      [
        {
          op: 'add',
          claim: {
            subject: `item:${item}`,
            slot: 'item.due',
            value: { due: { day } },
            source: 'you',
            text: 'You set a deadline.',
            force: 'settles',
            bound: 'exact'
          }
        }
      ],
      { now: at }
    );
  await setDue('repair', '2026-12-10', new Date(NOW.getTime() - 1000));
  await setDue('other', '2026-12-12', after);
  const read = async () => (await nodesNow([node], after))[0];
  assert.equal(
    (await read()).label,
    label,
    'older deadlines and unrelated changes do not age the summary'
  );
  const moved = await setDue('repair', '2026-12-12', after);
  const current = await read();
  assert.match(current.label, /Return bike.*Sat 12 Dec/);
  assert.doesNotMatch(current.label, /Thursday|Return keys/);
  assert.equal(current.earlierSummary, label);
  assert.equal(current.claim, id);
  assert.ok(moved.change);
  await undo(moved.change);
  assert.equal((await read()).label, label);
});

describe('Forget on a Memory line', () => {
  test('gone from Memory and every reader, not told back, kept out after the next run, Undo returns it', async () => {
    const { id, handle } = await finding('Your brother teases you about Odalys.', 'e:odalys-v');
    await sql(`insert into nodes (id, type, label, facts) values ('o:1', 'observation', $1, $2)`, [
      'Your brother teases you about Odalys.',
      JSON.stringify({ claim: id })
    ]);
    const node = { id: 'o:1', type: 'observation', label: 'Your brother teases you about Odalys.' };
    assert.equal((await nodesNow([node])).length, 1);

    const done = await privacy.forgetLine(id);
    assert.ok(done?.change);
    assert.equal((await claimById(id))?.status, 'superseded');
    assert.deepEqual(await nodesNow([node]), [], 'Memory leaves it out');
    const mine = await (await memory()).claims({ sources: ['you'] });
    assert.equal(mine.length, 1);
    assert.equal(mine[0].text, marks.FORGOTTEN_LINE, 'no word of the line is kept in its place');
    assert.equal(toldUuli(mine[0]), false, 'not a line of What you told Uuli');

    // The next run says it again: it stays out, as a corrected finding does.
    await formFindings(
      'uuli.reveal',
      [
        {
          text: 'Your brother still teases you about Odalys.',
          about: ['e:odalys-v'],
          confidence: 'high',
          receipts: [{ source: 'messages', detail: 'a line' }],
          bucket: 'people'
        }
      ],
      NOW
    );
    assert.equal(await claimByHandle(handle), null, 'nothing under its handle stands again');

    await undoChange(done!.change!);
    assert.equal((await claimById(id))?.status, 'standing', 'Undo puts it back');
  });

  test('every chat debug trace goes, since any prompt may hold the line', async () => {
    const { id } = await finding('You keep a spare key under the blue planter.', 'e:planter-v');
    const chat = join(tracesDir(), '7b0c6f1e-2a4d-4c39-9e1b-5d3f8a0c2e71');
    mkdirSync(chat, { recursive: true });
    writeFileSync(join(chat, 'a.json'), '{}');

    assert.ok((await privacy.forgetLine(id))?.change);

    assert.equal(existsSync(tracesDir()), false);
  });

  test('what the user told Uuli is not forgotten here: Remove takes it', async () => {
    const added = await apply('test', [
      {
        op: 'add',
        claim: {
          subject: 'self',
          text: 'I swim at the lido on Fridays.',
          source: 'you',
          force: 'settles',
          bound: 'exact'
        }
      }
    ]);
    assert.equal(await privacy.forgetLine(added.added[0]), null);
  });
});

describe('Forget a page or a whole site', () => {
  async function seed() {
    const visit = (id: string, host: string, title: string) =>
      sql(
        `insert into moments (id, at, source, app, kind, title, detail) values ($1, now(), 'browser', 'Safari', 'visit', $2, $3)`,
        [id, title, host]
      );
    await visit('visit:1', 'clinicnotes.example', 'Knee brace sizing guide');
    await visit('visit:2', 'clinicnotes.example', 'Physio exercises after a sprain');
    await visit('visit:3', 'ferrytimes.example', 'Ferry to Inchmurrin timetable');
    const event = (id: string, host: string, title: string) =>
      sql(
        `insert into events (id, at, seen, source, kind, handles, body) values ($1, now(), now(), 'browser.visits', 'visit', $2, $3)`,
        [id, [host], JSON.stringify({ title, host, browser: 'Safari' })]
      );
    await event('browser.visits:1', 'clinicnotes.example', 'Knee brace sizing guide');
    await event('browser.visits:2', 'clinicnotes.example', 'Physio exercises after a sprain');
    await event('browser.visits:3', 'ferrytimes.example', 'Ferry to Inchmurrin timetable');
    const page = (id: string, site: string, title: string, url: string) =>
      sql(
        `insert into nodes (id, type, source, kind, key, label, facts) values ($1, 'item', 'browser', 'page', $2, $3, $4)`,
        [id, `${site}:x${id}`, title, JSON.stringify({ site, url })]
      );
    await page(
      'i1',
      'clinicnotes.example',
      'Knee brace sizing guide',
      'https://clinicnotes.example/knee'
    );
    await page(
      'i2',
      'clinicnotes.example',
      'Physio exercises after a sprain',
      'https://clinicnotes.example/physio'
    );
    await page(
      'i3',
      'ferrytimes.example',
      'Ferry to Inchmurrin timetable',
      'https://ferrytimes.example/inch'
    );
    const passage = (id: string, item: string, title: string, url: string) =>
      sql(
        `insert into passages (id, source, kind, item, title, text, url) values ($1, 'browser', 'page', $2, $3, $3, $4)`,
        [id, item, title, url]
      );
    await passage('i1:0', 'i1', 'Knee brace sizing guide', 'https://clinicnotes.example/knee');
    await passage(
      'i2:0',
      'i2',
      'Physio exercises after a sprain',
      'https://clinicnotes.example/physio'
    );
    await passage('i3:0', 'i3', 'Ferry to Inchmurrin timetable', 'https://ferrytimes.example/inch');
  }
  const ids = async (table: string) =>
    ((await sql(`select id from ${table} order by id`)).rows as { id: string }[]).map((r) => r.id);

  test('one page from Your day: its visit, event, item and text go; the rest of the site stays', async () => {
    await seed();
    const forgot = await privacy.forgetWeb({ moment: 'visit:1' });
    assert.deepEqual(forgot, { visits: 1, passages: 1, events: 1, items: 1 });
    assert.deepEqual(await ids('moments'), ['visit:2', 'visit:3']);
    assert.deepEqual(await ids('passages'), ['i2:0', 'i3:0']);
    assert.deepEqual(await ids('nodes'), ['i2', 'i3']);
    assert.deepEqual(await ids('events'), ['browser.visits:2', 'browser.visits:3']);
    const setting = JSON.stringify(await (await memory()).getSetting('item-privacy'));
    assert.ok(!/knee|clinicnotes/i.test(setting), 'only hashes are kept, never its words');
  });

  test('forgetting a page removes every chat debug trace, since any prompt may hold it', async () => {
    await seed();
    const chat = join(tracesDir(), '3e9a1c52-6b7d-4f08-a2c4-91d0b7e5f364');
    mkdirSync(chat, { recursive: true });
    writeFileSync(join(chat, 'a.json'), '{}');

    assert.ok(await privacy.forgetWeb({ moment: 'visit:1' }));

    assert.equal(existsSync(tracesDir()), false);
  });

  test('a whole site from Memory: every page goes, another site stays, and it stays out later', async () => {
    await seed();
    const forgot = await privacy.forgetWeb({ node: 'i2' }, { site: true });
    assert.equal(forgot?.visits, 2);
    assert.deepEqual(await ids('moments'), ['visit:3']);
    assert.deepEqual(await ids('passages'), ['i3:0']);
    assert.deepEqual(await ids('nodes'), ['i3']);

    // A later visit is never logged, and a later scan leaves its pages and the site out.
    const later: UuliEvent = {
      id: 'browser.visits:9',
      at: NOW.toISOString(),
      seen: NOW.toISOString(),
      source: 'browser.visits',
      kind: 'visit',
      handles: ['www.clinicnotes.example'],
      body: { title: 'Ankle taping', host: 'www.clinicnotes.example', browser: 'Safari' }
    };
    const r = await admit({ id: 'browser.visits', runs: { everyMinutes: 2 } }, [later]);
    assert.equal(r.admitted, 0);
    const scanned: RawItem[] = [
      {
        source: 'browser',
        kind: 'domain',
        key: 'clinicnotes.example',
        label: 'clinicnotes.example',
        text: '',
        weight: 1
      },
      {
        source: 'browser',
        kind: 'page',
        key: 'p1',
        label: 'Ankle taping',
        text: '',
        weight: 1,
        facts: { site: 'clinicnotes.example' }
      },
      {
        source: 'browser',
        kind: 'page',
        key: 'p2',
        label: 'Ferry fares',
        text: '',
        weight: 1,
        facts: { site: 'ferrytimes.example' }
      }
    ];
    assert.deepEqual(
      (await marks.withoutForgotten(scanned)).map((i) => i.label),
      ['Ferry fares']
    );
  });
});

describe('Titles and dates only for a picked folder', () => {
  const clients = join(home, 'Documents', 'Clients');
  const access = (titlesOnly: string[]): AccessChoice => ({
    sources: { files: true },
    folders: [join(home, 'Documents')],
    titlesOnly,
    liveReads: true
  });

  test('setting it drops kept text from that folder only, and a chat lists but never opens it', async () => {
    mkdirSync(clients, { recursive: true });
    writeFileSync(join(clients, 'Kestrow terms.md'), 'The Kestrow rate is under contract.\n');
    writeFileSync(join(home, 'Documents', 'allotment.md'), 'Sow the parsnips late.\n');
    const mem = await memory();
    await mem.setSetting('access', access([]));
    const doc = (item: string, key: string) =>
      sql(
        `insert into events (id, at, seen, source, kind, handles, body) values ($1, now(), now(), 'files', 'item', '{}', $2)`,
        [`files:${item}`, JSON.stringify({ itemId: item, item: { kind: 'doc', key, label: key } })]
      );
    await doc('d1', '~/Documents/Clients/Kestrow terms.md');
    await doc('d2', '~/Documents/allotment.md');
    for (const [id, item] of [
      ['d1:0', 'd1'],
      ['d2:0', 'd2']
    ])
      await sql(
        `insert into passages (id, source, kind, item, title, text) values ($1, 'files', 'doc', $2, 'x', 'words')`,
        [id, item]
      );
    await sql(
      `insert into writing (id, source, register, text, conversation) values ('w1', 'documents', 'prose', 'mine', $1), ('w2', 'documents', 'prose', 'mine too', $2)`,
      [join(clients, 'Kestrow terms.md'), join(home, 'Documents', 'allotment.md')]
    );

    const picked = join(home, 'Documents');
    assert.deepEqual(await setTitlesOnly(clients, true), { ok: false, why: 'not-picked' });
    await mem.setSetting('access', { ...access([]), folders: [picked, clients] });
    const done = await setTitlesOnly(clients, true);
    assert.deepEqual(done, { ok: true, dropped: { passages: 1, writing: 1 } });
    assert.deepEqual(
      ((await sql(`select id from passages`)).rows as { id: string }[]).map((r) => r.id),
      ['d2:0']
    );
    assert.deepEqual(await folderModes(), [
      { path: picked, titlesOnly: false },
      { path: clients, titlesOnly: true }
    ]);
    const saved = (await mem.getSetting<AccessChoice>('access'))!;
    assert.equal(saved.liveReads, true, 'only its own field is written');

    const opened = await readFile('~/Documents/Clients/Kestrow terms.md', 1, 50, saved);
    assert.ok(!JSON.stringify(opened).includes('Kestrow rate'), 'a chat never opens it');
    assert.match(JSON.stringify(opened), /titles and dates only/);
    const listed = await listFolder('~/Documents/Clients', 1, saved);
    assert.match(JSON.stringify(listed), /Kestrow terms\.md/, 'its names are still listed');
    const found = await searchFiles('Kestrow rate', '~/Documents', 'text', 10, saved);
    assert.ok(!JSON.stringify(found).includes('under contract'), 'a search never reads its text');
    const open = await readFile('~/Documents/allotment.md', 1, 50, saved);
    assert.match(JSON.stringify(open), /parsnips/, 'another folder still opens');
  });
});
