// The questions Uuli asks beside an answer (docs/decisions/2026-12-09_uuli-speaks-only-from-state-or-stays-silent.md):
// each of a question's buttons changes the state. Extended to Make something's "Before you send"
// note, with the clock near midnight and across time zones. No code reads the answer's words
// (decision 4, 2026-12-09). Every name, address, item and event here is invented for this file.
import assert from 'node:assert/strict';
import { after, beforeEach, describe, test } from 'node:test';
import type { Claim, ClaimId, JsonValue } from '@uuli/contract';
import { emptyMemory, useThrowawayHome } from './home.ts';

useThrowawayHome('notes-contract', { closeMemory: true });

const { settle } = await import('#lib/server/truth/settle.ts');
type Base = import('#lib/server/truth/settle.ts').Base;
// Every import and the memory open come before any test is declared, so the file runs in one go.
const { memory } = await import('@uuli/memory');
const bind = await import('#lib/server/truth/bind.ts');
const { apply } = await import('#lib/server/truth/apply.ts');
const truthNow = await import('#lib/server/truth/now.ts');
const mem = await memory();
const { beforeYouSend } = await import('#lib/server/drafts.ts');
const { sayDue } = await import('#lib/server/truth/say.ts');

beforeEach(async () => {
  await emptyMemory();
});

/** One of Uuli's own lines about the user. */
async function uuliLine(text: string): Promise<ClaimId> {
  const done = await apply('test', [
    {
      op: 'add',
      claim: { subject: 'self', text, source: 'uuli.reveal', force: 'states', bound: 'sure' }
    }
  ]);
  return done.added[0];
}

async function openItem(id: string, title: string): Promise<void> {
  await mem.db.query(
    `insert into keepers (id, kind, title, title_by, status, evidence, found)
     values ($1, 'promise', $2, 'you', 'open', '[]', now())`,
    [id, title]
  );
}

const status = async (id: ClaimId) => (await mem.claims({ ids: [id] }))[0]?.status;
const openIds = async () => (await truthNow.items({ open: true })).map((i) => i.id).sort();

describe('"Still right?" on a line of Uuli\'s', () => {
  test('Yes keeps it and asks no more; No replaces it; each has Undo', async () => {
    const line = await uuliLine('You practise the fiddle on Wednesdays.');
    assert.equal((await bind.stillAsking([line])).length, 1);
    const yes = await bind.stillRight(line, true);
    assert.ok(yes.change);
    assert.deepEqual(await bind.stillAsking([line]), [], 'answered: asks no more');
    assert.equal(await status(line), 'standing');
    assert.ok(await bind.undoChange(yes.change!));
    assert.equal((await bind.stillAsking([line])).length, 1, 'Undo asks again');

    const no = await bind.stillRight(line, false);
    assert.ok(no.change);
    assert.notEqual(await status(line), 'standing', 'No takes the line away');
    assert.ok(await bind.undoChange(no.change!));
    assert.equal(await status(line), 'standing', 'Undo puts it back');
  });
});

describe('"Still on your list?" on an item', () => {
  test('No takes it off the list; Yes keeps it; Undo puts it back', async () => {
    await openItem('k-skates', 'Return the roller skates to Ines');
    await openItem('k-strings', 'Buy new fiddle strings');
    const no = await bind.stillOnList('k-skates', false);
    assert.deepEqual(await openIds(), ['k-strings']);
    assert.ok(no.change && (await bind.undoChange(no.change)));
    assert.deepEqual(await openIds(), ['k-skates', 'k-strings']);
    const yes = await bind.stillOnList('k-skates', true);
    assert.ok(yes.change);
    assert.deepEqual(await openIds(), ['k-skates', 'k-strings']);
  });
});

describe('"Did you mean" after a fix that named no line', () => {
  test('a pick binds the words to the one picked; "Neither" keeps them as said', async () => {
    const line = await uuliLine('You play in the ceilidh band on Tuesdays.');
    const target = { kind: 'claim' as const, claim: (await bind.claimById(line))! };
    const asked = await bind.chatFix('Band practice moved to Wednesdays.', [], { ask: [target] });
    assert.ok(asked.asking);
    assert.deepEqual(
      asked.asking!.options.map((o) => o.ref),
      [`claim:${line}`]
    );
    const picked = await bind.choose(asked.asking!.claim, `claim:${line}`);
    assert.ok(picked.change);
    assert.notEqual(await status(line), 'standing', 'the pick replaced the line it named');

    const other = await uuliLine('You walk Biscuit before work.');
    const t2 = { kind: 'claim' as const, claim: (await bind.claimById(other))! };
    const again = await bind.chatFix('Biscuit gets walked at lunch now.', [], { ask: [t2] });
    // "Neither": the words stay the user's, bound to nothing; the line stands.
    assert.equal(
      (await mem.claims({ ids: [again.asking!.claim] }))[0].bound,
      'unsure',
      'nothing bound before a pick'
    );
    assert.equal(await status(other), 'standing');
  });
});

describe('"Still right?" on a note a line doubts', () => {
  test('the line is right: the note ends; the note is right: it settles', async () => {
    const note = await bind.chatFix('The vet moved Biscuit to Friday.', [], { doubted: true });
    const first = note.added[0];
    assert.equal((await mem.claims({ ids: [first] }))[0].force, 'tentative');
    const lineRight = await bind.answerDoubt(first, true);
    assert.ok(lineRight.change);
    assert.notEqual(await status(first), 'standing', 'the doubted note ends');
    assert.ok(await bind.undoChange(lineRight.change!));

    const noteRight = await bind.answerDoubt(first, false);
    assert.ok(noteRight.change);
    const now = await mem.claims({ sources: ['you'], statuses: ['standing'] });
    assert.ok(
      now.some((c) => c.force === 'settles' && /Friday/.test(c.words ?? c.text)),
      'the note now settles'
    );
  });
});

describe('"Which is right?" on a slot with two sides', () => {
  let seq = 0;
  const claim = (value: JsonValue, saidAt: string, over: JsonValue, bound: Claim['bound']) =>
    ({
      id: `c:w${++seq}` as ClaimId,
      subject: 'item:k-ceilidh',
      about: [],
      text: 'A time.',
      words: null,
      wordsBy: null,
      origin: null,
      force: 'settles',
      bound,
      status: 'standing',
      saidAt,
      validFrom: null,
      validTo: null,
      over,
      question: null,
      confidence: null,
      evidence: [],
      receipts: [],
      seq,
      slot: 'item.due',
      value,
      source: 'you'
    }) as Claim;
  const at = (iso: string) => ({ due: { at: iso } });
  const EIGHT = '2027-01-13T20:00:00.000Z';
  const SEVEN = '2027-01-13T19:00:00.000Z';
  const base = (): Base => ({
    subject: 'item:k-ceilidh',
    slots: {
      'item.status': { value: { status: 'open' }, by: 'record' },
      'item.due': { value: at(SEVEN), by: 'record' }
    },
    parties: { agreed: ['you', 'person:e:p-ines'] }
  });
  const earlier = () => claim(at(EIGHT), '2027-01-05T10:00:00.000Z', at(EIGHT), 'sure');

  test('both sides are open before a press, and each button settles its own side', () => {
    assert.equal(settle(base(), [earlier()]).slots['item.due']?.contested, true);
    for (const side of [EIGHT, SEVEN]) {
      const press = claim(at(side), '2027-01-10T09:00:00.000Z', at(SEVEN), 'exact');
      const s = settle(base(), [earlier(), press]).slots['item.due'];
      assert.equal(s?.contested, false, side);
      assert.deepEqual(s?.value, at(side));
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Make something's "Before you send": from state by id, near midnight and across zones.

describe('"Before you send" under a draft', () => {
  const ZONES = ['Pacific/Auckland', 'America/Los_Angeles', 'Europe/London', 'Asia/Kolkata'];
  const zone = process.env.TZ;
  after(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  test('a day-only due says the same weekday and date in every zone, at 23:59 and at 00:01', async () => {
    await openItem('k-skates', 'Return the roller skates to Ines');
    await mem.db.query(`update keepers set due_day = '2027-01-15' where id = 'k-skates'`);
    const evidence = [{ n: 2, refs: ['item:k-skates'] }];
    for (const tz of ZONES) {
      process.env.TZ = tz;
      for (const [h, m] of [
        [23, 59],
        [0, 1]
      ]) {
        const now = new Date(2027, 0, 14, h, m);
        const text = await beforeYouSend([2], evidence, { now });
        assert.equal(
          text,
          `Before you send: Return the roller skates to Ines, due ${sayDue({ day: '2027-01-15' }, now)}.`,
          `${tz} ${h}:${m}`
        );
        assert.match(text!, /Fri/, `${tz}: the weekday is the due's own`);
      }
    }
  });

  test('a timed event says its local time in each zone, read from the calendar, never the AI', async () => {
    const at = '2027-01-15T00:30:00.000Z';
    await mem.replaceCalendarAhead({
      from: '2027-01-01T00:00:00.000Z',
      to: '2027-02-01T00:00:00.000Z',
      readAt: '2027-01-10T00:00:00.000Z',
      rows: [
        {
          id: 'ev-ceilidh@1',
          series: null,
          title: 'Ceilidh band practice',
          at,
          end: '2027-01-15T02:00:00.000Z',
          allDay: false,
          day: null,
          calendar: 'Home',
          location: null,
          invited: false,
          cancelled: false,
          people: 0,
          readAt: '2027-01-10T00:00:00.000Z',
          node: null
        }
      ]
    });
    const evidence = [{ n: 1, refs: ['event:ev-ceilidh@1'] }];
    for (const tz of ZONES) {
      process.env.TZ = tz;
      const now = new Date(2027, 0, 14, 23, 58);
      const text = await beforeYouSend([1], evidence, { now });
      assert.equal(text, `Before you send: Ceilidh band practice, ${sayDue({ at }, now)}.`, tz);
    }
  });

  test('a line with no id, or a number no line has, says nothing', async () => {
    const evidence = [{ n: 4, refs: [] }];
    assert.equal(await beforeYouSend([4], evidence), null);
    assert.equal(await beforeYouSend([9], evidence), null);
    assert.equal(await beforeYouSend([], evidence), null);
  });

  test('a done item says it is done; at most two lines are named', async () => {
    await openItem('k-a', 'Post the band flyer');
    await openItem('k-b', 'Book the hall');
    await openItem('k-c', 'Tune the fiddle');
    await mem.db.query(`update keepers set status = 'done' where id = 'k-a'`);
    const evidence = [
      { n: 1, refs: ['item:k-a'] },
      { n: 2, refs: ['item:k-b'] },
      { n: 3, refs: ['item:k-c'] }
    ];
    const text = await beforeYouSend([1, 2, 3], evidence);
    assert.equal(text, 'Before you send: Post the band flyer, done; Book the hall, on your list.');
  });
});
