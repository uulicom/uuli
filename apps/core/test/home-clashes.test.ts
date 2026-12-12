// Home's clash card, Your list and `/api/keepers` read through the truth layer: a press on a card,
// Change… or a slot claim changes what they return, checked by id, and a slot left open shows
// both sides and asks. Every person, place and event here is invented, and the wording is new.
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { ClaimSource } from '@uuli/contract';
import { emptyMemory, useThrowawayHome } from './home.ts';

useThrowawayHome('home-clashes');

const { memory } = await import('@uuli/memory');
const { apply } = await import('#lib/server/truth/apply.ts');
const bind = await import('#lib/server/truth/bind.ts');
const { listRows } = await import('#lib/server/truth/list.ts');
const clashRoute = await import('../src/routes/api/clashes/+server.ts');
const keepersRoute = await import('../src/routes/api/keepers/+server.ts');
const truthRoute = await import('../src/routes/api/truth/+server.ts');

beforeEach(() => emptyMemory());

const NOW = new Date();
const HOUR = 3_600_000;
/** Two days ahead at `h` o'clock, local: inside Home's week. */
const ahead = (h: number, m = 0) => {
  const d = new Date(NOW.getTime() + 2 * 86_400_000);
  d.setHours(h, m, 0, 0);
  return d;
};

/** Calendar occurrences as the calendar processor keeps them. */
async function calendar(rows: { id: string; title: string; at: Date }[]) {
  await (
    await memory()
  ).replaceCalendarAhead({
    from: new Date(NOW.getTime() - 2 * 86_400_000).toISOString(),
    to: new Date(NOW.getTime() + 120 * 86_400_000).toISOString(),
    readAt: NOW.toISOString(),
    rows: rows.map((r) => ({
      id: r.id,
      series: null,
      title: r.title,
      at: r.at.toISOString(),
      end: new Date(r.at.getTime() + HOUR).toISOString(),
      allDay: false,
      day: null,
      calendar: 'Home',
      location: null,
      invited: false,
      cancelled: false,
      people: 0,
      readAt: NOW.toISOString(),
      node: `n-${r.id}`
    }))
  });
}

/** A list row, as the watcher keeps it. */
async function item(id: string, title: string, kind: string, due: Date, committed = true) {
  await (
    await memory()
  ).db.query(
    `insert into keepers (id, kind, title, who, app, conversation, status, evidence, found, due, committed)
     values ($1, $2, $3, 'Wendeline Arbuckle', 'Messages', 'chat-wendeline', 'open', '[]', now(), $4, $5)`,
    [id, kind, title, due.toISOString(), committed]
  );
}

/** A slot claim, as a writer adds it. */
async function slotClaim(
  subject: `event:${string}` | `item:${string}`,
  slot: 'event.start' | 'item.status',
  value: Record<string, unknown>,
  source: ClaimSource = 'you',
  force: 'settles' | 'tentative' = 'settles'
) {
  return apply('test', [
    {
      op: 'add',
      claim: {
        subject,
        slot,
        value: value as never,
        text: 'A word about it.',
        source,
        force,
        bound: 'exact'
      }
    }
  ]);
}

interface Side {
  ref: string;
  asks?: { sides: { value: unknown }[] }[];
}
const clashes = async () =>
  ((await (await clashRoute.GET()).json()) as { clashes: { a: Side; b: Side }[] }).clashes;
const pairs = async () => (await clashes()).map((c) => [c.a.ref, c.b.ref]);

const post = (body: Record<string, unknown>) =>
  truthRoute.POST({
    request: new Request('http://uuli/api/truth', { method: 'POST', body: JSON.stringify(body) })
  } as never);

interface Row {
  subject: string;
  status: string;
  due: string | null;
  asks: { slot: string; yesNo: boolean; sides: { value: unknown; by: string }[] }[];
}
const keepers = async (status = 'open') =>
  (
    (await (
      await keepersRoute.GET({ url: new URL(`http://uuli/api/keepers?status=${status}`) } as never)
    ).json()) as { keepers: Row[] }
  ).keepers;

test("a clash names both sides by their truth ids, and I'm not going takes it away until Undo", async () => {
  await calendar([
    { id: 'kiln', title: 'Kiln firing at the Ropewalk', at: ahead(10) },
    { id: 'bellows', title: 'Bellows repair call', at: ahead(10, 30) }
  ]);
  assert.deepEqual(await pairs(), [['event:kiln', 'event:bellows']]);

  const side = await bind.targetOf('event:bellows');
  assert.ok(side, 'a clash side binds by its truth ref');
  const done = await bind.notGoing(side);
  assert.deepEqual(await pairs(), [], 'the side they skip no longer clashes');

  await bind.undoChange(done.change as number);
  assert.deepEqual(await pairs(), [['event:kiln', 'event:bellows']], 'Undo brings it back');
});

test('Sorted holds through the truth layer, whichever order the sides are named in', async () => {
  await calendar([
    { id: 'tide', title: 'Tide table walk', at: ahead(15) },
    { id: 'glaze', title: 'Glaze order pickup', at: ahead(15, 15) }
  ]);
  const r = await post({ action: 'sorted', a: 'event:glaze', b: 'event:tide' });
  assert.equal(r.status, 200);
  assert.deepEqual(await pairs(), [], 'a sorted pair is not raised again');
  const held = await (await memory()).claims({ handles: ['clash:event:glaze+event:tide'] });
  assert.equal(held.length, 1, 'kept under both ids, in one order');
});

test('a time the user moved is where the clash is worked out', async () => {
  await calendar([
    { id: 'loom', title: 'Loom threading class', at: ahead(9) },
    { id: 'ferry', title: 'Ferry to Skelling', at: ahead(11) }
  ]);
  assert.deepEqual(await pairs(), []);
  await slotClaim('event:loom', 'event.start', {
    at: ahead(11, 20).toISOString(),
    end: ahead(12, 20).toISOString()
  });
  assert.deepEqual(await pairs(), [['event:ferry', 'event:loom']]);
});

test('a plan on the list clashes until Change… puts it away', async () => {
  await calendar([{ id: 'quay', title: 'Quay cleanup', at: ahead(14) }]);
  await item('picnic', 'Picnic at Hollin Bank', 'plan', ahead(14, 15));
  assert.deepEqual(await pairs(), [['event:quay', 'item:picnic']]);
  await bind.itemChanged('picnic', 'we called the picnic off', { status: 'dismissed' });
  assert.deepEqual(await pairs(), []);
  assert.deepEqual(
    (await keepers()).map((k) => k.subject),
    [],
    'it leaves the open list too'
  );
  assert.deepEqual(
    (await keepers('done')).map((k) => [k.subject, k.status]),
    [['item:picnic', 'dismissed']]
  );
});

test('/api/keepers shows the due the user set, on the item it belongs to', async () => {
  await item('spoons', 'Carve two spoons for Wendeline', 'promise', ahead(18));
  const moved = ahead(20);
  await bind.itemChanged('spoons', 'make it eight in the evening', {
    due: { at: moved.toISOString() }
  });
  const [row] = await keepers();
  assert.equal(row.subject, 'item:spoons');
  assert.equal(new Date(row.due as string).getTime(), moved.getTime());
  const [same] = await listRows({ ids: ['spoons'] });
  assert.equal(new Date(same.due as string).getTime(), moved.getTime());
});

test('a slot left open shows both sides and asks, and the answer settles it by id', async () => {
  // Someone who did not organise the user's own event says it moved: the slot stays open.
  await calendar([
    { id: 'choir', title: 'Choir at St Brannock', at: ahead(19) },
    { id: 'supper', title: 'Supper with the Mabeys', at: ahead(19, 30) }
  ]);
  await slotClaim(
    'event:choir',
    'event.start',
    { at: ahead(20).toISOString(), end: ahead(21).toISOString() },
    'person:e:mabey'
  );
  const sides = (await clashes()).flatMap((c) => [c.a, c.b]);
  const choir = sides.find((s) => s.ref === 'event:choir');
  assert.ok(choir, 'the choir is on the card');
  assert.equal(choir.asks?.[0]?.sides.length, 2, 'both times are shown');

  const seven = choir.asks?.[0]?.sides.find(
    (s) => Date.parse((s.value as { at: string }).at) === ahead(19).getTime()
  );
  assert.ok(seven, 'the calendar time is one side');
  const r = await post({
    action: 'settle-slot',
    subject: 'event:choir',
    slot: 'event.start',
    value: seven.value
  });
  assert.equal(r.status, 200);
  const after = (await clashes()).flatMap((c) => [c.a, c.b]);
  assert.ok(
    after.every((s) => !s.asks?.length),
    'settled, nothing is asked any more'
  );
});

test('an item someone only hints is done asks Yes, It moved or Forget it; Forget it puts it away', async () => {
  await item('ladder', 'Lend the long ladder', 'ask', ahead(12), false);
  await slotClaim(
    'item:ladder',
    'item.status',
    { status: 'done' },
    'person:e:arbuckle',
    'tentative'
  );
  const [row] = await keepers();
  assert.equal(row.subject, 'item:ladder');
  assert.equal(row.asks[0]?.slot, 'item.status');
  assert.equal(row.asks[0]?.yesNo, true);
  assert.equal(row.asks[0]?.sides.length, 2);

  const r = await post({ action: 'forget', subject: 'item:ladder' });
  assert.equal(r.status, 200);
  assert.deepEqual(await keepers(), []);
});
