// The truth layer on PGlite: `apply` writes claims, status, links and the change together; `undo`
// puts back everything one action reached; the readers settle every subject as they read it, lay
// routines on their days and say where the calendar read stops; and the code sweep reaches the new
// tables. Every person, item, event and word here is invented.
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { addDays, dayOf, weekdayOf, type ClaimId } from '@uuli/contract';
import { useEmbedder } from '@uuli/models';
import { ownAxes } from './fake-embed.ts';
import { emptyMemory, useThrowawayHome } from './home.ts';

useThrowawayHome('truth');

const { memory } = await import('@uuli/memory');
const { apply, undo, TruthError } = await import('#lib/server/truth/apply.ts');
const now = await import('#lib/server/truth/now.ts');
const { openGate } = await import('#lib/server/gate/index.ts');
const { forgetOneTimeCodes } = await import('#lib/server/codes.ts');

before(() => useEmbedder(ownAxes()));
after(() => useEmbedder(null));
beforeEach(() => emptyMemory());

const DAY = 86_400_000;
const NOW = new Date();
const inDays = (d: number, h = 0) => new Date(NOW.getTime() + d * DAY + h * 3_600_000);
const ASKER = 'e:p-wren';

/** Everything the store holds that Undo must put back: statuses and links. */
async function state() {
  const mem = await memory();
  const claims = (await mem.claims()).map((c) => `${c.id}=${c.status}`).sort();
  const links = (await mem.claimLinks()).map((l) => `${l.from}>${l.kind}>${l.to}`).sort();
  return { claims, links };
}

/** Status agrees with the links: a superseded claim has a supersedes link from a claim in play. */
async function statusAgreesWithLinks() {
  const mem = await memory();
  const all = new Map((await mem.claims()).map((c) => [c.id, c]));
  const links = await mem.claimLinks({ kinds: ['supersedes'] });
  for (const c of all.values()) {
    const by = links.filter((l) => l.to === c.id).map((l) => all.get(l.from)?.status);
    const replaced = by.some((s) => s === 'standing' || s === 'contested' || s === 'superseded');
    assert.equal(c.status === 'superseded', replaced, `${c.id} is ${c.status}`);
  }
}

async function askRow(id: string, dueDay: string) {
  const mem = await memory();
  await mem.db.query(
    `insert into keepers (id, kind, title, who, person, due_day, status)
     values ($1, 'ask', 'Bring the folding chairs to the fete', 'Wren', $2, $3, 'open')`,
    [id, ASKER, dueDay]
  );
}

describe('apply and undo', () => {
  test('a prose correction replaces one of Uuli’s claims, and Undo puts it back', async () => {
    const first = await apply('reveal', [
      {
        op: 'add',
        claim: {
          subject: 'self',
          text: 'You run the allotment rota.',
          source: 'uuli.reveal',
          force: 'states',
          bound: 'sure'
        }
      }
    ]);
    const [guess] = first.added;
    const before = await state();
    const fix = await apply('not-right', [
      {
        op: 'supersede',
        target: guess,
        claim: {
          subject: 'self',
          text: 'Ines runs the allotment rota, not you.',
          words: 'ines does the rota not me',
          wordsBy: 'you',
          source: 'you',
          force: 'settles',
          bound: 'exact'
        }
      }
    ]);
    const held = await now.standing({ touching: ['self'] });
    assert.deepEqual(
      held.map((c) => c.text),
      ['Ines runs the allotment rota, not you.']
    );
    await statusAgreesWithLinks();
    assert.ok(fix.change);
    assert.ok(await undo(fix.change));
    assert.deepEqual(
      (await state()).claims.filter((c) => !c.endsWith('=undone')),
      before.claims
    );
    assert.deepEqual((await state()).links, before.links);
    assert.equal(await undo(fix.change), null, 'an action is undone once');
  });

  test('a Uuli writer cannot replace what the user said: it contests it', async () => {
    const mine = await apply('told', [
      {
        op: 'add',
        claim: {
          subject: 'self',
          text: 'You stopped climbing.',
          source: 'you',
          force: 'settles',
          bound: 'exact'
        }
      }
    ]);
    const next = await apply('mirror', [
      {
        op: 'supersede',
        target: mine.added[0],
        claim: {
          subject: 'self',
          text: 'You climb most weeks.',
          source: 'uuli.mirror',
          force: 'states',
          bound: 'sure'
        }
      }
    ]);
    const mem = await memory();
    const [held, theirs] = await mem.claims({ ids: [mine.added[0], next.added[0]] });
    assert.equal(held.status, 'standing');
    assert.equal(theirs.status, 'contested');
    assert.deepEqual(await mem.claimLinks({ ids: [theirs.id] }), [
      { from: theirs.id, to: held.id, kind: 'contests' }
    ]);
  });

  test('a bad subject, slot or value is refused before anything is written', async () => {
    await assert.rejects(
      apply('bad', [
        {
          op: 'add',
          claim: {
            subject: 'item:k1',
            slot: 'event.start',
            value: { at: 'x' },
            text: 'x',
            source: 'you',
            force: 'settles',
            bound: 'exact'
          }
        }
      ]),
      TruthError
    );
    await assert.rejects(
      apply('bad', [
        {
          op: 'add',
          claim: {
            subject: 'item:k1',
            slot: 'item.due',
            value: { due: 'Friday' },
            text: 'x',
            source: 'you',
            force: 'settles',
            bound: 'exact'
          }
        }
      ]),
      TruthError
    );
    assert.equal((await (await memory()).claims()).length, 0);
  });

  test('words that hold a secret are not kept, and the claim they replace still goes', async () => {
    const mem = await memory();
    const guess = await apply('reveal', [
      {
        op: 'add',
        claim: {
          subject: 'self',
          text: 'You make pots at home.',
          source: 'uuli.reveal',
          force: 'states',
          bound: 'sure'
        }
      }
    ]);
    const fix = await apply('not-right', [
      {
        op: 'supersede',
        target: guess.added[0],
        claim: {
          subject: 'self',
          text: 'The kiln club password is glaze-2291.',
          source: 'you',
          wordsBy: 'you',
          force: 'settles',
          bound: 'exact'
        }
      }
    ]);
    assert.equal(fix.refused, 1);
    assert.deepEqual(fix.added, []);
    assert.equal((await mem.claims({ ids: guess.added }))[0].status, 'ended');
  });

  test('any run of corrections, undone newest first, ends where it started', async () => {
    await askRow('k1', addDays(dayOf(NOW), 3));
    const start = await state();
    const changes: number[] = [];
    const days = [5, 6, 2, 9, 4];
    const sources = [
      'you',
      `person:${ASKER}`,
      'person:e:p-stranger',
      'you',
      `person:${ASKER}`
    ] as const;
    for (const [i, d] of days.entries()) {
      const r = await apply('fix', [
        {
          op: 'add',
          claim: {
            subject: 'item:k1',
            slot: 'item.due',
            value: { due: { day: addDays(dayOf(NOW), d) } },
            text: `Due in ${d} days.`,
            source: sources[i],
            force: i === 2 ? 'tentative' : 'settles',
            bound: 'exact',
            saidAt: new Date(NOW.getTime() + i * 60_000).toISOString()
          }
        }
      ]);
      if (r.change) changes.push(r.change);
      await statusAgreesWithLinks();
    }
    for (const c of changes.reverse()) assert.ok(await undo(c));
    const end = await state();
    assert.deepEqual(end.links, start.links);
    assert.deepEqual(
      end.claims.filter((c) => !c.endsWith('=undone')),
      start.claims
    );
  });
});

describe('the readers', () => {
  test('a list item settles: the user’s date holds, the asker’s later one moves it, a stranger’s opens it', async () => {
    const was = addDays(dayOf(NOW), 3);
    const mine = addDays(dayOf(NOW), 5);
    const theirs = addDays(dayOf(NOW), 8);
    await askRow('k2', was);
    await apply('change', [
      {
        op: 'add',
        claim: {
          subject: 'item:k2',
          slot: 'item.due',
          value: { due: { day: mine } },
          text: `Due ${mine}.`,
          source: 'you',
          force: 'settles',
          bound: 'exact'
        }
      }
    ]);
    let [item] = await now.items({ ids: ['k2'] });
    assert.deepEqual(item.due, { day: mine });
    assert.deepEqual(item.slots['item.due']?.also, [
      { value: { due: { day: was } }, source: 'record' }
    ]);
    assert.deepEqual(item.contested, []);

    const later = await apply('message', [
      {
        op: 'add',
        claim: {
          subject: 'item:k2',
          slot: 'item.due',
          value: { due: { day: theirs } },
          text: `Wren says it is due ${theirs}.`,
          words: 'can we say the 8th instead',
          wordsBy: 'them',
          source: `person:${ASKER}`,
          origin: 'messages',
          force: 'settles',
          bound: 'sure',
          saidAt: new Date(NOW.getTime() + 60_000).toISOString()
        }
      }
    ]);
    [item] = await now.items({ ids: ['k2'] });
    assert.deepEqual(item.due, { day: theirs }, 'the asker sets their own deadline');
    assert.deepEqual(item.contested, []);
    const carried = item.slots['item.due']?.also[0];
    assert.deepEqual([carried?.value, carried?.source], [{ due: { day: mine } }, 'you']);

    assert.ok(later.change && (await undo(later.change)));
    [item] = await now.items({ ids: ['k2'] });
    assert.deepEqual(item.due, { day: mine });

    const stranger = 'e:p-quill';
    await apply('message', [
      {
        op: 'add',
        claim: {
          subject: 'item:k2',
          slot: 'item.due',
          value: { due: { day: theirs } },
          text: `Quill says it is due ${theirs}.`,
          words: 'pretty sure that got pushed back',
          wordsBy: 'them',
          source: `person:${stranger}`,
          origin: 'messages',
          force: 'settles',
          bound: 'sure',
          saidAt: new Date(NOW.getTime() + 120_000).toISOString()
        }
      }
    ]);
    [item] = await now.items({ ids: ['k2'] });
    assert.deepEqual(item.due, { day: mine }, 'the user’s word holds until they answer');
    assert.deepEqual(item.contested, ['item.due']);
    assert.deepEqual(
      item.slots['item.due']?.sides.map((s) => s.value),
      [{ due: { day: mine } }, { due: { day: theirs } }]
    );
    const subject = await now.subjectNow('item:k2');
    assert.deepEqual(subject?.contested, ['item.due']);
  });

  test('a “That’s wrong” with no new value takes a slot claim out of play', async () => {
    await askRow('k3', addDays(dayOf(NOW), 3));
    const said = await apply('message', [
      {
        op: 'add',
        claim: {
          subject: 'item:k3',
          slot: 'item.status',
          value: { status: 'done' },
          text: 'Wren says it is sorted.',
          source: `person:${ASKER}`,
          force: 'settles',
          bound: 'sure'
        }
      }
    ]);
    assert.equal((await now.items({ ids: ['k3'] }))[0].status, 'done');
    await apply('thats-wrong', [
      {
        op: 'supersede',
        target: said.added[0],
        claim: {
          subject: 'item:k3',
          text: 'It is not sorted yet.',
          source: 'you',
          wordsBy: 'you',
          force: 'settles',
          bound: 'exact'
        }
      }
    ]);
    const [item] = await now.items({ ids: ['k3'] });
    assert.equal(item.status, 'open');
    assert.deepEqual(
      item.prose.map((c) => c.text),
      ['It is not sorted yet.']
    );
    await statusAgreesWithLinks();
  });

  test('the agenda settles events, lays routines on their days and says where the read stops', async () => {
    const mem = await memory();
    const readAt = NOW.toISOString();
    const choir = (w: number) => {
      const at = inDays(1 + 7 * w, 2).toISOString();
      return {
        id: `7@${at}`,
        series: '7',
        title: 'Choir practice',
        at,
        end: null,
        allDay: false,
        day: null,
        calendar: 'Home',
        location: 'Hall B',
        invited: false,
        cancelled: false,
        people: 0,
        readAt
      };
    };
    const nurse = inDays(2, 3).toISOString();
    await mem.replaceCalendarAhead({
      from: inDays(-2).toISOString(),
      to: inDays(10).toISOString(),
      readAt,
      rows: [
        choir(0),
        choir(1),
        {
          ...choir(0),
          id: `9@${nurse}`,
          series: null,
          title: 'Nurse appointment',
          at: nurse,
          location: null,
          invited: true
        }
      ]
    });
    // The user is not going to choir any more, and the nurse moved by 20 minutes.
    await apply('told', [
      {
        op: 'add',
        claim: {
          subject: 'series:7',
          slot: 'event.attending',
          value: { going: false },
          text: 'You are not going to choir.',
          source: 'you',
          force: 'settles',
          bound: 'exact'
        }
      },
      {
        op: 'add',
        claim: {
          subject: `event:9@${nurse}`,
          slot: 'event.start',
          value: { at: new Date(Date.parse(nurse) + 20 * 60_000).toISOString() },
          text: 'The nurse appointment is 20 minutes later.',
          source: 'you',
          force: 'settles',
          bound: 'exact'
        }
      },
      {
        op: 'add',
        claim: {
          subject: 'routine:futsal',
          slot: 'routine.when',
          value: {
            weekdays: [weekdayOf(addDays(dayOf(NOW), 4))],
            time: '19:00',
            minutes: 60,
            title: 'Futsal'
          },
          text: 'Futsal is weekly at 7 PM.',
          source: 'you',
          force: 'settles',
          bound: 'exact'
        }
      }
    ]);

    const a = await now.agenda(inDays(0), inDays(14));
    const events = a.entries.filter((e) => e.kind === 'event');
    assert.deepEqual(
      events.map((e) => [e.title, e.going]),
      [
        ['Choir practice', false],
        ['Nurse appointment', null],
        ['Choir practice', false]
      ]
    );
    const moved = events.find((e) => e.title === 'Nurse appointment');
    assert.equal(Date.parse(moved?.at ?? ''), Date.parse(nurse) + 20 * 60_000);
    assert.deepEqual(
      moved?.slots['event.start']?.also.map((s) => s.source),
      ['calendar']
    );
    const futsal = a.entries.filter((e) => e.kind === 'routine');
    assert.equal(futsal.length, 2, 'a weekly routine falls twice in two weeks');
    assert.ok(futsal.every((f) => f.title === 'Futsal' && f.timed));
    assert.equal(a.readTo, inDays(10).toISOString());
    assert.equal(a.complete, false, 'the window runs past the read');
    assert.equal((await now.agenda(inDays(0), inDays(5))).complete, true);

    // Through a gate that may not carry calendar titles, the times stay and the titles go.
    const gate = await openGate('panel');
    const gated = await now.events(inDays(0), inDays(14), { gate });
    assert.equal(gated.length, 3);
    assert.ok(gated.every((e) => e.title === null));
  });

  test('a claim that holds a secret stays out of a gated read, and stays on the Mac', async () => {
    const mem = await memory();
    await apply('told', [
      {
        op: 'add',
        claim: {
          subject: 'self',
          text: 'You keep the club’s accounts.',
          source: 'you',
          wordsBy: 'you',
          force: 'settles',
          bound: 'exact'
        }
      }
    ]);
    // Kept before the door knew it: the gate still holds it back at the exit.
    await mem.writeTruth({
      action: 'test',
      at: NOW,
      add: [
        {
          id: 'c:secret',
          subject: 'self',
          about: [],
          slot: null,
          value: null,
          text: 'The club safe password is tidepool-88.',
          words: null,
          wordsBy: 'you',
          source: 'you',
          origin: null,
          force: 'settles',
          bound: 'exact',
          status: 'standing',
          saidAt: NOW.toISOString(),
          validFrom: null,
          validTo: null,
          over: null,
          question: null,
          confidence: null,
          evidence: [],
          receipts: []
        }
      ],
      statuses: [],
      links: { add: [], remove: [] }
    });
    // A rule of the user's own is a topic their AI applies: it holds nothing back here.
    await mem.saveGuardrail({
      id: 'say:accounts',
      kind: 'never_say',
      phrase: 'accounts',
      builtin: false,
      enabled: true
    });
    const gate = await openGate('chat');
    assert.deepEqual(
      (await now.standing({ touching: ['self'] }, { gate })).map((c) => c.text),
      ['You keep the club’s accounts.']
    );
    assert.equal((await now.standing({ touching: ['self'] })).length, 2);
  });

  test('built text shows only the parts whose claims all stand', async () => {
    const mem = await memory();
    const r = await apply('reveal', [
      {
        op: 'add',
        claim: {
          subject: 'self',
          text: 'You bake for the market.',
          source: 'uuli.reveal',
          force: 'states',
          bound: 'sure'
        }
      },
      {
        op: 'add',
        claim: {
          subject: 'self',
          text: 'You run on Sundays.',
          source: 'uuli.reveal',
          force: 'states',
          bound: 'sure'
        }
      }
    ]);
    const [bake, run] = r.added as [ClaimId, ClaimId];
    await mem.setRendering({
      key: 'reveal:headline',
      parts: [
        { text: 'You bake for the Saturday market.', rests_on: [bake] },
        { text: 'Sunday runs keep you steady.', rests_on: [run] }
      ],
      builtSeq: await mem.truthSeq(),
      builtAt: NOW.toISOString()
    });
    assert.equal((await now.rendering('reveal:headline'))?.fresh, true);
    await apply('not-right', [
      {
        op: 'supersede',
        target: run,
        claim: {
          subject: 'self',
          text: 'You stopped running.',
          source: 'you',
          force: 'settles',
          bound: 'exact'
        }
      }
    ]);
    const built = await now.rendering('reveal:headline');
    assert.equal(built?.fresh, false);
    assert.deepEqual(built?.shown, ['You bake for the Saturday market.']);
  });
});

describe('the code sweep', () => {
  test('the code sweep takes a claim whose words hold a one-time code', async () => {
    const mem = await memory();
    // The door keeps a code in someone's words out of a new claim.
    const fresh = await apply('message', [
      {
        op: 'add',
        claim: {
          subject: 'self',
          text: 'Wren sent a login code.',
          words: 'Your code is 482913. Do not share it.',
          wordsBy: 'them',
          source: `person:${ASKER}`,
          force: 'states',
          bound: 'sure'
        }
      }
    ]);
    assert.equal(fresh.refused, 1);
    // One kept before the door knew is swept.
    await mem.writeTruth({
      action: 'test',
      at: NOW,
      add: [
        {
          id: 'c:old',
          subject: 'self',
          about: [],
          slot: null,
          value: null,
          text: 'Wren sent a login code.',
          words: 'Your verification code is 482913',
          wordsBy: 'them',
          source: `person:${ASKER}`,
          origin: 'messages',
          force: 'states',
          bound: 'sure',
          status: 'standing',
          saidAt: NOW.toISOString(),
          validFrom: null,
          validTo: null,
          over: null,
          question: null,
          confidence: null,
          evidence: [],
          receipts: []
        }
      ],
      statuses: [],
      links: { add: [], remove: [] }
    });
    const swept = await forgetOneTimeCodes();
    assert.ok(swept.claims >= 1);
    assert.equal((await mem.claims({ ids: ['c:old'] })).length, 0);
  });
});
