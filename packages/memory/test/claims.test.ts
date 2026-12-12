// The truth layer's store: claims, links, built text and changes are written whole, read back as
// written, and cleared by Forget and the reset with the calendar ahead. Every row is invented.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ClaimId } from '@uuli/contract';
import { Memory, type CalendarAheadRow, type ClaimInput } from '../src/index.ts';

const AT = '2026-12-01T09:00:00.000Z';

function claim(id: ClaimId, over: Partial<ClaimInput> = {}): ClaimInput {
  return {
    id,
    subject: 'self',
    about: [],
    slot: null,
    value: null,
    text: 'You keep the allotment rota.',
    words: null,
    wordsBy: 'uuli',
    source: 'uuli.reveal',
    origin: null,
    force: 'states',
    bound: 'sure',
    status: 'standing',
    saidAt: AT,
    validFrom: null,
    validTo: null,
    over: null,
    question: null,
    confidence: null,
    evidence: [],
    receipts: [],
    ...over
  };
}

function occurrence(n: number, over: Partial<CalendarAheadRow> = {}): CalendarAheadRow {
  const at = new Date(Date.parse(AT) + n * 7 * 86_400_000).toISOString();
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
    readAt: AT,
    ...over
  };
}

test('one action writes its claims, statuses, links and change together, and reads back', async () => {
  const m = await Memory.temporary();
  const first = await m.writeTruth({
    action: 'reveal',
    at: new Date(AT),
    add: [claim('c:1')],
    statuses: [],
    links: { add: [], remove: [] }
  });
  const fix = await m.writeTruth({
    action: 'not-right',
    at: new Date('2026-12-02T10:00:00Z'),
    add: [
      claim('c:2', {
        text: 'Ines keeps the allotment rota, not you.',
        words: 'ines does the rota',
        wordsBy: 'you',
        source: 'you',
        force: 'settles',
        bound: 'exact',
        saidAt: '2026-12-02T10:00:00.000Z'
      })
    ],
    statuses: [{ id: 'c:1', status: 'superseded', was: 'standing' }],
    links: { add: [{ from: 'c:2', to: 'c:1', kind: 'supersedes' }], remove: [] }
  });
  assert.ok(fix > first);
  assert.equal(await m.truthSeq(), fix);

  const all = await m.claims();
  assert.deepEqual(
    all.map((c) => [c.id, c.status, c.source]),
    [
      ['c:1', 'superseded', 'uuli.reveal'],
      ['c:2', 'standing', 'you']
    ]
  );
  assert.equal(all[1].words, 'ines does the rota');
  assert.deepEqual(await m.claimLinks({ ids: ['c:1'] }), [
    { from: 'c:2', to: 'c:1', kind: 'supersedes' }
  ]);
  const change = await m.truthChange(fix);
  assert.deepEqual(change?.undo, {
    added: ['c:2'],
    statuses: [{ id: 'c:1', was: 'standing' }],
    links: { added: [{ from: 'c:2', to: 'c:1', kind: 'supersedes' }], removed: [] }
  });
  assert.deepEqual([...(change?.claims ?? [])].sort(), ['c:1', 'c:2']);
  assert.deepEqual(
    (await m.claims({ statuses: ['standing'], touching: ['self'] })).map((c) => c.id),
    ['c:2']
  );
});

test('a slot value the table cannot hold is refused, and nothing of that action is kept', async () => {
  const m = await Memory.temporary();
  await assert.rejects(
    m.writeTruth({
      action: 'bad',
      at: new Date(AT),
      add: [claim('c:1'), claim('c:2', { force: 'shouts' as never })],
      statuses: [],
      links: { add: [], remove: [] }
    })
  );
  assert.equal((await m.claims()).length, 0);
  assert.equal(await m.truthSeq(), 0);
});

test('built text is stored whole and found by key or prefix', async () => {
  const m = await Memory.temporary();
  await m.setRendering({
    key: 'reveal:headline',
    parts: [{ text: 'You run the Thursday choir.', rests_on: ['c:1'] }],
    builtSeq: 0,
    builtAt: AT
  });
  await m.setRendering({ key: 'mirror:1', parts: [], builtSeq: 0, builtAt: AT });
  assert.deepEqual((await m.rendering('reveal:headline'))?.parts, [
    { text: 'You run the Thursday choir.', rests_on: ['c:1'] }
  ]);
  assert.deepEqual(
    (await m.renderings('reveal:')).map((r) => r.key),
    ['reveal:headline']
  );
  assert.equal(await m.deleteRenderings(['mirror:1']), 1);
});

test('the calendar ahead is replaced whole, read by window, series or id, and records its read', async () => {
  const m = await Memory.temporary();
  await m.replaceCalendarAhead({
    from: AT,
    to: '2027-04-01T00:00:00.000Z',
    readAt: AT,
    rows: [occurrence(0), occurrence(1), occurrence(2)]
  });
  assert.equal((await m.calendarAhead({ series: ['7'] })).length, 3);
  const week = await m.calendarAhead({
    from: new Date('2026-12-07T00:00:00Z'),
    to: new Date('2026-12-14T00:00:00Z')
  });
  assert.deepEqual(
    week.map((r) => r.id),
    [occurrence(1).id]
  );
  assert.equal(week[0].location, 'Hall B');
  assert.equal((await m.calendarRead())?.to, '2027-04-01T00:00:00.000Z');

  // A newer read replaces the rows, so an occurrence no longer on the calendar is gone.
  await m.replaceCalendarAhead({ from: AT, to: AT, readAt: AT, rows: [occurrence(2)] });
  assert.deepEqual(
    (await m.calendarAhead({ ids: [occurrence(0).id, occurrence(2).id] })).map((r) => r.id),
    [occurrence(2).id]
  );
});

test('Forget takes the calendar ahead and the claims that rest on a source alone, never the user’s', async () => {
  const m = await Memory.temporary();
  await m.replaceCalendarAhead({ from: AT, to: AT, readAt: AT, rows: [occurrence(0)] });
  await m.writeTruth({
    action: 'test',
    at: new Date(AT),
    add: [
      claim('c:cal', { origin: 'calendar', source: 'calendar' }),
      claim('c:msg', { origin: 'messages', source: 'person:e:p-1' }),
      claim('c:you', { origin: 'calendar', source: 'you', wordsBy: 'you' }),
      claim('c:read', { receipts: [{ source: 'calendar', detail: 'weekly choir' }] }),
      claim('c:mixed', {
        receipts: [
          { source: 'calendar', detail: 'weekly choir' },
          { source: 'git', detail: 'commits' }
        ]
      })
    ],
    statuses: [],
    links: { add: [{ from: 'c:you', to: 'c:cal', kind: 'contests' }], remove: [] }
  });
  const forgot = await m.forgetSource('calendar', []);
  assert.equal(forgot.calendar, 1);
  assert.equal(forgot.claims, 2);
  assert.deepEqual(
    (await m.claims()).map((c) => c.id),
    ['c:msg', 'c:you', 'c:mixed']
  );
  assert.deepEqual(await m.claimLinks(), []);
  assert.equal(await m.calendarRead(), null);
  assert.equal((await m.calendarAhead({ series: ['7'] })).length, 0);
  // The change that named a forgotten claim goes with it.
  assert.equal(await m.truthSeq(), 0);
});

test('the reset clears every truth table and the calendar ahead', async () => {
  const m = await Memory.temporary();
  await m.replaceCalendarAhead({ from: AT, to: AT, readAt: AT, rows: [occurrence(0)] });
  await m.writeTruth({
    action: 'test',
    at: new Date(AT),
    add: [claim('c:1'), claim('c:2', { source: 'you' })],
    statuses: [],
    links: { add: [{ from: 'c:2', to: 'c:1', kind: 'contests' }], remove: [] }
  });
  await m.setRendering({ key: 'reveal:headline', parts: [], builtSeq: 1, builtAt: AT });
  await m.resetGathered();
  assert.equal((await m.claims()).length, 0);
  assert.equal((await m.claimLinks()).length, 0);
  assert.equal((await m.renderings()).length, 0);
  assert.equal(await m.truthSeq(), 0);
  assert.equal((await m.calendarAhead({ series: ['7'] })).length, 0);
  assert.equal(await m.calendarRead(), null);
});

test('deleting a claim takes its links and the changes that name it', async () => {
  const m = await Memory.temporary();
  await m.writeTruth({
    action: 'test',
    at: new Date(AT),
    add: [claim('c:1'), claim('c:2')],
    statuses: [],
    links: { add: [{ from: 'c:2', to: 'c:1', kind: 'supersedes' }], remove: [] }
  });
  assert.equal(await m.deleteClaims(['c:1']), 1);
  assert.deepEqual(await m.claimLinks(), []);
  assert.equal(await m.truthSeq(), 0);
  assert.deepEqual(
    (await m.claimWords()).map((c) => c.id),
    ['c:2']
  );
});

test("a claim's keys and tellings move in place, a handle prefix finds it, and it goes whole", async () => {
  const m = await Memory.temporary();
  await m.writeTruth({
    action: 'topics',
    at: new Date(AT),
    add: [
      claim('c:clay', {
        subject: 'topic:clay',
        text: 'Into clay',
        source: 'uuli.topics',
        handle: 'topic:clay',
        keys: ['beginner', 'clay', 'wheel']
      }),
      claim('c:told', { source: 'you', handle: 'you:rota', evidence: ['you:told:1'] })
    ],
    statuses: [],
    links: { add: [], remove: [] }
  });
  const seq = await m.truthSeq();
  await m.reviseClaim('c:clay', { keys: ['clay', 'glaze', 'wheel'] });
  await m.reviseClaim('c:told', { evidence: ['you:told:1', 'you:told:2'] });
  // A revision is no change the user could undo.
  assert.equal(await m.truthSeq(), seq);
  const [clay] = await m.claims({ ids: ['c:clay'] });
  assert.deepEqual(clay.keys, ['clay', 'glaze', 'wheel']);
  const [told] = await m.claims({ handlePrefix: 'you:' });
  assert.deepEqual(told.evidence, ['you:told:1', 'you:told:2']);
  // Leaving a basis out keeps it.
  await m.reviseClaim('c:clay', { receipts: [{ source: 'browser', detail: 'clay' }] });
  assert.deepEqual((await m.claims({ ids: ['c:clay'] }))[0].keys, ['clay', 'glaze', 'wheel']);
  await m.deleteClaims(['c:clay']);
  assert.deepEqual(
    (await m.claims()).map((c) => c.id),
    ['c:told']
  );
  await m.close();
});

test('the old beliefs table is gone once the schema runs', async () => {
  const m = await Memory.temporary();
  const r = await m.db.query<{ n: number }>(
    `select count(*)::int as n from information_schema.tables where table_name = 'beliefs'`
  );
  assert.equal(r.rows[0].n, 0);
  await m.close();
});
