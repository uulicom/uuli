// Piece 2 of the truth layer: every way a fact or a correction comes in writes claims through
// `apply`, bound by id. The tag grammar is checked by code; "Not right?" ticks sentences and keeps
// the rest; "Still right?" finds siblings by subject id; a fix that names no line asks; Undo goes
// through the change. Every person, place, item and word here is invented, and the wording is new.
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { addDays, dayOf, type ClaimId } from '@uuli/contract';
import { useEmbedder } from '@uuli/models';
import { axis, ownAxes, sameUnitVector } from './fake-embed.ts';
import { emptyMemory, useThrowawayHome } from './home.ts';

useThrowawayHome('truth-bind');

const { memory } = await import('@uuli/memory');
const { tagOf } = await import('#lib/server/live/note-tool.ts');
const { toolNote } = await import('./tool-notes.ts');
const { sentencesOf } = await import('#lib/truth/sentences.ts');
const { apply } = await import('#lib/server/truth/apply.ts');
const bind = await import('#lib/server/truth/bind.ts');
const formed = await import('#lib/server/truth/formed.ts');
const truthNow = await import('#lib/server/truth/now.ts');
const { noteOut, keepNotes, unnote, withStillRight } = await import('#lib/server/noted.ts');
type NoteShown = import('#lib/server/noted.ts').NoteShown;
const { formFindings } = await import('#lib/server/truth/findings.ts');
const { copyBefore, holdUndo, takeBack } = await import('#lib/server/undo.ts');
const route = await import('../src/routes/api/truth/+server.ts');

before(() => useEmbedder(ownAxes()));
after(() => useEmbedder(null));
beforeEach(() => emptyMemory());

const NOW = new Date();
const DAY = 86_400_000;
const inDays = (d: number, h = 0) => new Date(NOW.getTime() + d * DAY + h * 3_600_000);

/** One claim of Uuli's, added as a writer adds it. */
async function uuliClaim(text: string, over: Record<string, unknown> = {}): Promise<ClaimId> {
  const done = await apply('test', [
    {
      op: 'add',
      claim: {
        subject: 'self',
        text,
        source: 'uuli.reveal',
        force: 'states',
        bound: 'sure',
        ...over
      }
    }
  ]);
  return done.added[0];
}

async function claim(id: string) {
  return (await (await memory()).claims({ ids: [id] }))[0];
}

/** A list row, as the watcher would keep it. */
async function itemRow(id: string, title: string, kind = 'ask', extra = '') {
  await (
    await memory()
  ).db.query(
    `insert into keepers (id, kind, title, who, app, conversation, status, evidence, found${extra ? ', due_day' : ''})
     values ($1, $2, $3, 'Ottoline Pike', 'Messages', 'chat-ottoline', 'open', '[]', now()${extra ? ', $4' : ''})`,
    extra ? [id, kind, title, extra] : [id, kind, title]
  );
}

/** One calendar occurrence, with the Memory node the scan keeps for it. */
async function eventRow(id: string, title: string, at: Date, node: string, series?: string) {
  const mem = await memory();
  await mem.replaceCalendarAhead({
    from: inDays(-2).toISOString(),
    to: inDays(120).toISOString(),
    readAt: NOW.toISOString(),
    rows: [
      {
        id,
        series: series ?? null,
        title,
        at: at.toISOString(),
        end: new Date(at.getTime() + 3_600_000).toISOString(),
        allDay: false,
        day: null,
        calendar: 'Home',
        location: null,
        invited: false,
        cancelled: false,
        people: 0,
        readAt: NOW.toISOString(),
        node
      }
    ]
  });
}

describe('what a fix says changed, from the note tool’s fields', () => {
  test('a plain fix names its lines', () => {
    assert.deepEqual(tagOf([7], undefined), { lines: [7], kind: 'claim' });
    assert.deepEqual(tagOf([3, 5], {}), { lines: [3, 5], kind: 'claim' });
  });

  test('a time is a 24-hour clock, and a bad one is a plain fix', () => {
    assert.deepEqual(tagOf([7], { time: '10:20' }), { lines: [7], kind: 'time', time: '10:20' });
    assert.deepEqual(tagOf([7], { time: '25:10' }), { lines: [7], kind: 'claim' });
    assert.deepEqual(tagOf([7], { time: 'half ten' }), { lines: [7], kind: 'claim' });
  });

  test('a day must be a real date, with its time when one is given', () => {
    assert.deepEqual(tagOf([6], { day: '2026-12-10' }), {
      lines: [6],
      kind: 'day',
      day: '2026-12-10'
    });
    assert.deepEqual(tagOf([4], { day: '2026-12-11', time: '08:15' }), {
      lines: [4],
      kind: 'day',
      day: '2026-12-11',
      time: '08:15'
    });
    assert.deepEqual(tagOf([6], { day: '2026-02-30' }), { lines: [6], kind: 'claim' });
    assert.deepEqual(tagOf([6], { day: 'next Thursday' }), { lines: [6], kind: 'claim' });
  });

  test('not going and stopped', () => {
    assert.equal(tagOf([9], { off: 'not going' }).kind, 'not-going');
    assert.equal(tagOf([6], { off: 'stopped' }).kind, 'stopped');
  });

  test('a note carries its checked tag, and sure false against a line doubts it', () => {
    assert.deepEqual(
      toolNote('The physio slot is 10:20, not 10.', { fixes: 4, changed: { time: '10:20' } }),
      {
        text: 'The physio slot is 10:20, not 10.',
        because: 'The physio slot is 10:20, not 10.',
        fixes: [4],
        tags: [{ lines: [4], kind: 'time', time: '10:20' }],
        changes: true
      }
    );
    const doubted = toolNote('The demo never moved.', { fixes: 1, sure: false, against: 2 });
    assert.deepEqual([doubted.fixes, doubted.doubts, doubted.unsure], [[1], [2], true]);
  });
});

describe('sentences and the user’s words', () => {
  test('a claim splits into its sentences the same way on both sides', () => {
    assert.deepEqual(
      sentencesOf('You run the seed swap.  You also fix the bikes! Do you teach it?'),
      ['You run the seed swap.', 'You also fix the bikes!', 'Do you teach it?']
    );
    assert.deepEqual(sentencesOf('It costs 4.50 a week.'), ['It costs 4.50 a week.']);
  });
});

describe('Uuli’s own facts become claims', () => {
  test('reveal findings become claims with handles; a second run keeps them; a dropped one retires', async () => {
    // Each line is about its own thing, by id: the next run finds it again by that, not its words.
    const lines = (claims: string[]) =>
      claims.map((text, i) => ({
        text,
        about: [i === 0 ? 'e:bees' : 'e:choir'],
        confidence: 'medium' as const,
        receipts: [{ source: 'messages', detail: 'a line' }],
        bucket: 'home'
      }));
    const first = ['You keep bees on the allotment.', 'You sing tenor in a choir.'];
    const handles = await formFindings('uuli.reveal', lines(first), NOW);
    const mem = await memory();
    let held = await mem.claims({ sources: ['uuli.reveal'], statuses: ['standing'] });
    assert.deepEqual(held.map((c) => c.text).sort(), [...first].sort());
    assert.ok(held.every((c) => c.handle?.startsWith('finding:') && c.id.startsWith('c:')));
    assert.ok(held.every((c) => c.origin === 'messages'));

    const again = await formFindings('uuli.reveal', lines([first[0]]), NOW);
    assert.equal(again[0], handles[0], 'the same finding, by what it is about');
    held = await mem.claims({ sources: ['uuli.reveal'] });
    assert.equal(held.length, 2, 'formed again, no second claim');
    assert.deepEqual(
      held.map((c) => [c.text, c.status]).sort(),
      [
        [first[0], 'standing'],
        [first[1], 'retired']
      ].sort()
    );
  });

  test('the headline is built text, a claim per sentence', async () => {
    await formed.formHeadline({ headline: 'You grow things. You fix things. You sing.' });
    const r = await truthNow.rendering(formed.HEADLINE);
    assert.deepEqual(r?.shown, ['You grow things.', 'You fix things.', 'You sing.']);
    // A new headline retires the last one's claims.
    await formed.formHeadline({ headline: 'You build sheds.' });
    assert.deepEqual((await truthNow.rendering(formed.HEADLINE))?.shown, ['You build sheds.']);
    assert.equal(
      (await (await memory()).claims({ sources: ['uuli.reveal'], statuses: ['retired'] })).length,
      3
    );
  });
});

describe('“Not right?” ticks sentences, by id', () => {
  test('the ticked sentence goes, the rest is kept, the words show as typed; Undo puts it back', async () => {
    const id = await uuliClaim(
      'You bake for the village fete. You also judge the jam contest. You run on Sundays.',
      { handle: 'finding:fete' }
    );
    const done = await bind.notRight(id, {
      wrong: [1],
      words: "I've never judged anything, I just enter."
    });
    assert.deepEqual(done.kept, ['You bake for the village fete.', 'You run on Sundays.']);
    // The user's words are theirs, as typed ("You corrected"); the belief is Uuli's own words.
    assert.equal(done.told, "I've never judged anything, I just enter.");
    assert.equal((await claim(id)).status, 'superseded');
    const mem = await memory();
    const standing = await mem.claims({ statuses: ['standing'] });
    assert.deepEqual(standing.map((c) => [c.source, c.text]).sort(), [
      ['uuli.reveal', 'You bake for the village fete. You run on Sundays.'],
      ['you', "I've never judged anything, I just enter."]
    ]);
    // The kept claim answers to the same press next time, by its handle.
    assert.equal(
      (await bind.claimByHandle('finding:fete'))?.text,
      'You bake for the village fete. You run on Sundays.'
    );

    assert.ok(done.change && (await bind.undoChange(done.change)));
    assert.equal((await claim(id)).status, 'standing');
    assert.equal((await mem.claims({ statuses: ['standing'] })).length, 1);
  });

  test('no tick, or every tick, is the whole claim; with no words it says so', async () => {
    const id = await uuliClaim('You coach the under-nines. You drive the minibus.');
    const done = await bind.notRight(id, { wrong: [0, 1] });
    assert.deepEqual(done.kept, []);
    assert.equal(done.told, null);
    const replaced = (await (await memory()).claims({ sources: ['you'] }))[0];
    assert.match(replaced.text, /^You said this is not right: You coach/);
  });

  test('saving the headline with no sentences ticked corrects the whole headline', async () => {
    await formed.formHeadline({ headline: 'You knit. You read late.' });
    const done = await bind.partsNotRight(formed.HEADLINE, [], { words: 'I coach these days.' });
    assert.ok(done.change);
    assert.deepEqual(done.kept, []);
    assert.deepEqual((await truthNow.rendering(formed.HEADLINE))?.shown, []);
  });

  test('a headline sentence marked wrong leaves the others showing', async () => {
    await formed.formHeadline({ headline: 'You knit. You referee hockey. You read late.' });
    const done = await bind.partsNotRight(formed.HEADLINE, [1], { words: 'No hockey, ever.' });
    assert.ok(done.change);
    assert.deepEqual((await truthNow.rendering(formed.HEADLINE))?.shown, [
      'You knit.',
      'You read late.'
    ]);
  });

  test('“Still right?” finds Uuli’s claims on the same subject by id, never by words', async () => {
    const topic = 'topic:topic:kites';
    const fixed = await uuliClaim('Into kite flying', { subject: topic, source: 'uuli.topics' });
    const sibling = await uuliClaim('You fly kites at the dunes every spring.', {
      about: [topic]
    });
    // Same words, another subject: never offered.
    await uuliClaim('Into kite flying, again', {
      subject: 'topic:topic:sails',
      source: 'uuli.topics'
    });
    await uuliClaim('You fly kites at the dunes every spring.');
    // Every claim near the user's words in meaning: what is asked is chosen by id.
    useEmbedder(sameUnitVector);
    const done = await bind
      .notRight(fixed, { words: 'I gave the kites to my niece.' })
      .finally(() => useEmbedder(ownAxes()));
    assert.deepEqual(
      done.stillRight.map((s) => s.claim),
      [sibling]
    );
    const no = await bind.stillRight(sibling, false);
    assert.equal((await claim(sibling)).status, 'superseded');
    assert.ok(no.change && (await bind.undoChange(no.change)));
    const yes = await bind.stillRight(sibling, true);
    assert.equal((await claim(sibling)).status, 'standing');
    const links = await (await memory()).claimLinks({ ids: [sibling], kinds: ['answers'] });
    assert.equal(links.length, 1);
    assert.ok(yes.change);
  });

  test('“Still right?” never asks about a list item by meaning alone: no id shared, no question', async () => {
    await itemRow('k:lido', 'Meet Ottoline at the Lido', 'promise');
    await itemRow('k:invoice', 'Send Ottoline the invoice', 'promise');
    const line = await uuliClaim('You swim at the Lido with Ottoline on Sundays.');
    // The words and the Lido item share a meaning, and nothing else.
    useEmbedder(async (texts) => texts.map((t) => axis(/lido/i.test(t) ? 1 : 2)));
    const done = await bind
      .notRight(line, { words: "Ottoline doesn't swim, the lido is just me." })
      .finally(() => useEmbedder(ownAxes()));
    assert.deepEqual(done.stillRight, []);
  });

  test('No on a list item asked about takes it off the list, and Undo asks again', async () => {
    await itemRow('k:lido', 'Meet Ottoline at the Lido', 'promise');
    await itemRow('k:invoice', 'Send Ottoline the invoice', 'promise');
    const no = await bind.stillOnList('k:lido', false);
    assert.deepEqual(
      (await truthNow.items({ open: true })).map((i) => i.id),
      ['k:invoice'],
      'off the list'
    );
    assert.ok(no.change && (await bind.undoChange(no.change)));
    assert.deepEqual((await truthNow.items({ open: true })).map((i) => i.id).sort(), [
      'k:invoice',
      'k:lido'
    ]);
  });

  test('“That’s wrong” on an answer never binds by meaning: with several lines cited it asks which, in cite order', async () => {
    const { correctAnswer } = await import('#lib/server/corrections.ts');
    const swim = await uuliClaim('You swim at the Lido on Sundays.');
    const gate = await uuliClaim('You painted the side gate last week.');
    const db = (await memory()).db;
    await db.query(`insert into chats (id, title) values ('c-wrong', 'Weekends')`);
    await db.query(
      `insert into chat_messages (id, chat_id, role, text, refs)
       values ('a-wrong', 'c-wrong', 'uuli', 'Two things you did.', $1::jsonb)`,
      [JSON.stringify([`claim:${gate}`, `claim:${swim}`])]
    );
    const done = await correctAnswer('a-wrong', 'I stopped the Sunday swim in October.');
    // However near in meaning one is, nothing is bound: Uuli asks which (owner, 2026-12-09).
    assert.equal((await claim(swim)).status, 'standing');
    assert.equal((await claim(gate)).status, 'standing');
    assert.deepEqual(
      done.asking?.options.map((o) => o.ref),
      [`claim:${gate}`, `claim:${swim}`]
    );
  });

  test('a reveal question’s No button replaces the line; Yes answers it; typed words are never read', async () => {
    const line = await uuliClaim('Wren might be your sister. Is she?');
    await bind.answerLine(line, 'Wren is not your sister.', { button: 'no' });
    assert.equal((await claim(line)).status, 'superseded');
    const other = await uuliClaim('Basil might be your neighbour. Is he?');
    const yes = await bind.answerLine(other, 'Basil is your neighbour.', { button: 'yes' });
    assert.equal((await claim(other)).status, 'standing');
    // A button keeps no words of its own: the fact it answered is what shows.
    const [told] = await (await memory()).claims({ ids: yes.added });
    assert.equal(told.words, null);
    assert.equal(told.text, 'Basil is your neighbour.');
    // Typed words answer the line, whatever they say: "no" typed is their words, not the button.
    for (const typed of ['no', 'No.', 'nope', 'Not really, she is my cousin.']) {
      const q = await uuliClaim(`Iris might be your aunt (${typed}).`);
      const done = await bind.answerLine(q, 'Iris and you.', typed);
      assert.equal((await claim(q)).status, 'standing', typed);
      const [kept] = await (await memory()).claims({ ids: done.added });
      assert.equal(kept.words, typed.trim());
    }
  });
});

describe('Home’s clash buttons, by id', () => {
  test('“I’m not going” on a calendar side settles attending; Undo takes it back', async () => {
    await eventRow('31@x', 'Choir dress rehearsal', inDays(2, 3), 'node-choir');
    const t = await bind.targetOf('node:node-choir');
    assert.equal(t?.kind, 'event');
    const done = await bind.notGoing(t!);
    let [ev] = await truthNow.events(inDays(1), inDays(4));
    assert.equal(ev.going, false);
    assert.ok(done.change && (await bind.undoChange(done.change)));
    [ev] = await truthNow.events(inDays(1), inDays(4));
    assert.equal(ev.going, null);
  });

  test('“I’m not going” on a list side, and “Sorted” on both', async () => {
    await itemRow('k:quiz', 'Quiz night at the Anchor', 'plan');
    await eventRow('32@x', 'Parents evening', inDays(3, 1), 'node-parents');
    const item = await bind.targetOf('keeper:k:quiz');
    const event = await bind.targetOf('node:node-parents');
    await bind.notGoing(item!);
    const [k] = await truthNow.items({ ids: ['k:quiz'] });
    assert.equal(k.status, 'dismissed');
    const sorted = await bind.sorted(item!, event!);
    const said = (await (await memory()).claims({ ids: sorted.added }))[0];
    assert.equal(said.subject, 'item:k:quiz');
    assert.deepEqual(said.about, ['event:32@x']);
  });

  test('a side that names nothing is refused', async () => {
    assert.equal(await bind.targetOf('node:nowhere'), null);
    assert.equal(await bind.targetOf('keeper:k:none'), null);
  });
});

describe('Change… on Your list, by id', () => {
  test('each field it set is a slot claim, and the list’s Undo takes them back', async () => {
    await itemRow('k:gate', 'Paint the side gate', 'ask');
    const mem = await memory();
    const copy = await copyBefore(mem.db, [{ table: 'keepers', where: `id = 'k:gate'` }]);
    const day = addDays(dayOf(NOW), 4);
    await mem.db.query(`update keepers set due_day = $1, committed = true where id = 'k:gate'`, [
      day
    ]);
    const change = await bind.itemChanged('k:gate', "I'll do it Friday", {
      due: { day },
      committed: true
    });
    let [k] = await truthNow.items({ ids: ['k:gate'] });
    assert.deepEqual(k.due, { day });
    assert.equal(k.owner, 'you');
    const handle = await holdUndo(mem.db, copy, {}, [change]);
    assert.ok(handle && (await takeBack(mem.db, handle)));
    [k] = await truthNow.items({ ids: ['k:gate'] });
    assert.equal(k.due, null);
    assert.equal(k.owner, null);
    assert.equal(
      (await mem.claims({ subjects: ['item:k:gate'], statuses: ['standing'] })).length,
      0
    );
  });
});

/** A recall as `noteOut` reads it: numbered lines and their cites. */
const recallOf = (lines: Record<number, string>) =>
  ({
    evidence: Object.entries(lines).map(([n, cite]) => ({ n: Number(n), cite, text: '' }))
  }) as unknown as Parameters<typeof noteOut>[0];

describe('a chat’s fixes, by the note tool’s fields', () => {
  test('a time on an event line moves it, “not going” settles attending, all one Undo', async () => {
    await eventRow('40@x', 'Dentist check-up', inDays(3, 2), 'node-dentist');
    const r = recallOf({ 1: 'ahead:node:node-dentist' });
    const at = new Date(inDays(3, 2));
    const hh = String((at.getHours() + 1) % 24).padStart(2, '0');
    const notes = [
      toolNote('The dentist moved an hour later.', { fixes: 1, changed: { time: `${hh}:00` } })
    ];
    const [kept] = await keepNotes(
      'line-1',
      notes.map((n) => noteOut(r, n))
    );
    assert.ok(kept.truth);
    const [ev] = await truthNow.events(inDays(1), inDays(6));
    assert.equal(new Date(ev.at).getHours(), (at.getHours() + 1) % 24);
    assert.equal(new Date(ev.at).getMinutes(), 0);
    assert.deepEqual(
      ev.slots['event.start']?.also.map((s) => s.source),
      ['calendar'],
      'the calendar’s time rides along'
    );
    assert.ok(await bind.undoChange(kept.truth!));
    const [back] = await truthNow.events(inDays(1), inDays(6));
    assert.equal(back.at, at.toISOString());
  });

  test('“stopped” on a repeating event stops every week of it, by its series (eval 13)', async () => {
    const mem = await memory();
    const row = (id: string, days: number) => ({
      id,
      series: 'swim',
      title: 'Saturday swim',
      at: inDays(days, 9).toISOString(),
      end: inDays(days, 10).toISOString(),
      allDay: false,
      day: null,
      calendar: 'Home',
      location: null,
      invited: false,
      cancelled: false,
      people: 0,
      readAt: NOW.toISOString(),
      node: null
    });
    await mem.replaceCalendarAhead({
      from: inDays(-2).toISOString(),
      to: inDays(120).toISOString(),
      readAt: NOW.toISOString(),
      rows: [row('swim@1', 3), row('swim@2', 10)]
    });
    const [first] = await mem.calendarAhead({ ids: ['swim@1'] });
    const done = await bind.chatFix('Maya quit her Saturday swim.', [
      {
        target: { kind: 'event', subject: 'event:swim@1', row: first },
        tag: { lines: [1], kind: 'stopped' }
      }
    ]);
    assert.ok(done.change);
    const evs = await truthNow.events(inDays(1), inDays(14));
    assert.deepEqual(
      evs.map((e) => e.on),
      [false, false],
      'every week of it is off'
    );
    assert.ok(await bind.undoChange(done.change!));
    assert.deepEqual(
      (await truthNow.events(inDays(1), inDays(14))).map((e) => e.on),
      [true, true]
    );
  });

  test('a note a line doubts is kept tentative and asks “Still right?” about that line (eval 13)', async () => {
    await eventRow('41@x', 'Demo for the studio', inDays(3, 2), 'node-demo');
    const at = new Date(inDays(3, 2));
    const hh = String((at.getHours() + 1) % 24).padStart(2, '0');
    const r = {
      evidence: [
        { n: 1, cite: 'ahead:node:node-demo', text: '' },
        { n: 2, cite: 'passage:p-1', text: 'Mon 30 Nov, a message: the demo moved an hour later.' }
      ]
    } as unknown as Parameters<typeof noteOut>[0];
    // Not sure: a newer line (2) plainly says otherwise, so the note doubts it.
    const notes = [
      toolNote('The demo never moved, it is at the usual time.', {
        fixes: 1,
        changed: { time: `${hh}:00` },
        sure: false,
        against: 2
      })
    ];
    assert.deepEqual(notes[0].doubts, [2]);
    const [kept] = await keepNotes(
      'line-doubt',
      notes.map((n) => noteOut(r, n))
    );
    assert.ok(kept.doubt);
    /** The user's line as the page reads it. */
    const lineOf = (k: typeof kept): { noted: NoteShown[] }[] => [{ noted: [k] }];
    let [ev] = await truthNow.events(inDays(1), inDays(6));
    assert.equal(ev.at, at.toISOString(), 'a tentative word moves nothing');
    assert.ok(ev.contested.includes('event.start'), 'it opens the slot with both sides');
    const [line] = await withStillRight(lineOf(kept));
    const chip = line.noted![0].stillRight?.[0];
    assert.equal(chip?.claim, `doubt:${kept.doubt!.claims[0]}`);
    assert.equal(chip?.text, 'Mon 30 Nov, a message: the demo moved an hour later.');
    // "No, not right": the line is wrong, so the user's word stands and settles.
    const mine = await bind.answerDoubt(kept.doubt!.claims[0], false);
    [ev] = await truthNow.events(inDays(1), inDays(6));
    assert.equal(new Date(ev.at).getHours(), (at.getHours() + 1) % 24);
    assert.equal((await withStillRight(lineOf(kept)))[0].noted![0].stillRight, undefined);
    // Undo asks again; "Yes, keep it": the line holds, and the note ends.
    assert.ok(mine.change && (await bind.undoChange(mine.change)));
    assert.equal((await withStillRight(lineOf(kept)))[0].noted![0].stillRight?.length, 1);
    await bind.answerDoubt(kept.doubt!.claims[0], true);
    [ev] = await truthNow.events(inDays(1), inDays(6));
    assert.equal(ev.at, at.toISOString());
    assert.ok(!ev.contested.length);
  });

  test('a list line: a fix never changes the item; the words are kept', async () => {
    await itemRow('k:boiler', 'Ring about the boiler', 'ask');
    await itemRow('k:forms', 'Send the club forms', 'ask');
    const r = recallOf({ 2: 'keeper:k:boiler', 3: 'keeper:k:forms' });
    const notes = [
      toolNote('I said I would ring about the boiler.', { fixes: 2 }),
      toolNote('The club forms went in today.', { fixes: 3 }),
      toolNote('Actually the forms are due later.', { fixes: 3, changed: { day: 'Someday' } })
    ];
    await keepNotes(
      'line-2',
      notes.map((n) => noteOut(r, n))
    );
    const [boiler, forms] = await truthNow.items({ ids: ['k:boiler', 'k:forms'] });
    assert.equal(boiler.owner, null);
    assert.equal(forms.status, 'open');
    // Kept as the user's word, as something they told Uuli, not on the item.
    const told = await (await memory()).claims({ sources: ['you'], statuses: ['standing'] });
    assert.ok(
      told.some((c) => c.words === 'Actually the forms are due later.'),
      'kept as the user’s word'
    );
  });

  test('a fix on a claim line replaces it with the user’s words, as they said them', async () => {
    const id = await uuliClaim('Your cousin Tamsin runs the bakery.', {
      handle: 'finding:tamsin'
    });
    const r = recallOf({ 5: `claim:${id}` });
    const notes = [toolNote('Tamsin is my sister-in-law, not my cousin.', { fixes: 5 })];
    await keepNotes(
      'line-3',
      notes.map((n) => noteOut(r, n))
    );
    assert.equal((await claim(id)).status, 'superseded');
    const mine = (await (await memory()).claims({ sources: ['you'], statuses: ['standing'] }))[0];
    // Kept as said, never turned into a belief's words: the belief is written again apart.
    assert.equal(mine.text, 'Tamsin is my sister-in-law, not my cousin.');
    assert.equal(mine.words, 'Tamsin is my sister-in-law, not my cousin.');
  });

  test('a fix that names no line asks which, never guessing by words; the pick binds by id', async () => {
    await itemRow('k:pots', 'Collect the pots from the kiln', 'ask');
    const line = await uuliClaim('You throw pots on Wednesdays.', { handle: 'finding:pots' });
    const r = recallOf({ 1: 'keeper:k:pots', 2: `claim:${line}`, 3: 'people' });
    const notes = [{ ...toolNote('The pottery night is Thursdays now.'), unbound: true as const }];
    // The lines the answer used are never the offer by themselves: the chat gives `ask` from
    // what is near the note in meaning (`pickOptions`, in fix-candidates.test.ts).
    const out = noteOut(r, notes[0]);
    assert.equal(out.ask, undefined);
    const [kept] = await keepNotes('line-4', [{ ...out, ask: ['keeper:k:pots', `claim:${line}`] }]);
    assert.deepEqual(
      kept.asking?.options.map((o) => o.label),
      ['Collect the pots from the kiln', 'You throw pots on Wednesdays.']
    );
    const asked = await claim(kept.asking!.claim);
    assert.equal(asked.bound, 'unsure');
    assert.equal((await claim(line)).status, 'standing', 'nothing replaced before they pick');

    const picked = await bind.choose(kept.asking!.claim, `claim:${line}`);
    assert.equal((await claim(line)).status, 'superseded');
    assert.equal((await claim(kept.asking!.claim)).status, 'retired');
    assert.ok(picked.change && (await bind.undoChange(picked.change)));
    assert.equal((await claim(line)).status, 'standing');
  });

  test('a pick of an event moved since it was offered binds to the same event at its new time', async () => {
    // Offered at 10:00, then moved to 11:00 in this turn: the occurrence's id changed with its start.
    await eventRow('77@new', 'Kiln firing with Ottoline', inDays(2, 11), 'node:kiln');
    const mem = await memory();
    await mem.replaceCalendarAhead({
      from: inDays(-2).toISOString(),
      to: inDays(120).toISOString(),
      readAt: NOW.toISOString(),
      rows: (await mem.calendarAhead({ from: inDays(-2), to: inDays(120) })).map((r) => ({
        ...r,
        id: `77@${r.at}`
      }))
    });
    const asked = (
      await apply('test', [
        {
          op: 'add',
          claim: {
            subject: 'self',
            text: 'The kiln firing runs long.',
            source: 'you',
            force: 'settles',
            bound: 'unsure'
          }
        }
      ])
    ).added[0];
    const old = `event:77@${inDays(2, 10).toISOString()}`;
    const picked = await bind.choose(asked, old);
    assert.ok(picked.change);
    const told = (await mem.claims({ sources: ['you'] })).find((c) => c.bound === 'exact');
    assert.equal(told?.subject, `event:77@${inDays(2, 11).toISOString()}`);
  });

  test('with nothing to offer, the note is kept as the user’s word and asks nothing', async () => {
    const notes = [{ ...toolNote('The kiln is fixed.'), unbound: true as const }];
    const [kept] = await keepNotes('line-5', [noteOut(recallOf({}), notes[0])]);
    assert.equal(kept.asking, undefined);
    assert.equal(
      (await claim((await (await memory()).claims({ sources: ['you'] }))[0].id)).bound,
      'sure'
    );
  });

  test('Undo on a note takes back its truth change', async () => {
    const hedge = await uuliClaim('You trim the hedge for Ottoline each spring.', {
      handle: 'finding:hedge'
    });
    const mem = await memory();
    const chatId = 'chat-undo';
    await mem.db.query(`insert into chats (id, title) values ($1, 'Undo test')`, [chatId]);
    await mem.db.query(
      `insert into chat_messages (id, chat_id, role, text) values ('m-1', $1, 'you', 'I will trim it')`,
      [chatId]
    );
    const notes = [toolNote('I trim the hedge in autumn now.', { fixes: 1 })];
    const [kept] = await keepNotes(
      'm-1',
      notes.map((n) => noteOut(recallOf({ 1: `claim:${hedge}` }), n))
    );
    assert.equal((await claim(hedge)).status, 'superseded');
    assert.ok(await unnote(chatId, 'm-1', kept.id));
    assert.equal((await claim(hedge)).status, 'standing');
  });
});

describe('the press route', () => {
  async function post(body: unknown) {
    const r = await route.POST({
      request: new Request('http://127.0.0.1/api/truth', {
        method: 'POST',
        body: JSON.stringify(body)
      })
    } as unknown as Parameters<typeof route.POST>[0]);
    return (await r.json()) as Record<string, unknown>;
  }

  test('a press binds by the claim id the card read, and Undo goes through the change', async () => {
    const id = await uuliClaim('You volunteer at the lido. You swim at dawn.', {
      handle: 'finding:lido'
    });
    const got = await route.GET({
      url: new URL('http://127.0.0.1/api/truth?handle=finding:lido')
    } as unknown as Parameters<typeof route.GET>[0]);
    const { target } = (await got.json()) as { target: { claim: string; sentences: string[] } };
    assert.equal(target.claim, id);
    assert.equal(target.sentences.length, 2);
    const done = await post({
      action: 'not-right',
      claim: id,
      wrong: [1],
      words: 'I swim at noon'
    });
    assert.deepEqual(done.kept, ['You volunteer at the lido.']);
    assert.equal(done.told, 'I swim at noon');
    const undone = await post({ action: 'undo', change: done.change });
    assert.equal(undone.ok, true);
    assert.equal((await claim(id)).status, 'standing');
  });

  test('a bad press is refused before anything is written', async () => {
    await assert.rejects(post({ action: 'not-right', claim: 'obs:nope', wrong: [] }));
    await assert.rejects(post({ action: 'not-right', claim: 'c:missing', wrong: [] }));
    await assert.rejects(post({ action: 'not-going', ref: 'node:none' }));
    assert.equal((await (await memory()).claims()).length, 0);
  });
});

test('opening an activity topic shows current related tellings while preserving its historical receipts', async () => {
  const { topicNotes } = await import('#lib/server/topic-notes.ts');
  const topic = 'topic:44';
  const own = (line: string, fields = {}) => uuliClaim(line, { source: 'you', ...fields });
  const named = await own('I finished studying marbling last winter.');
  const linked = await own('I now teach that workshop.', { about: [topic] });
  await own('The new marblington show is tonight.');
  await own('I start marbling again next year.', { validFrom: inDays(90).toISOString() });
  const read = () => topicNotes('Marbling', '44', NOW);
  assert.deepEqual(new Set(await read()), new Set([named, linked]));
  await apply('correction', [
    {
      op: 'supersede',
      target: named,
      claim: {
        subject: 'self',
        text: 'I teach typography now.',
        source: 'you',
        force: 'settles',
        bound: 'sure'
      }
    }
  ]);
  assert.ok(!(await read()).includes(named));
});
