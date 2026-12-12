// Abilities, the place a plugin's ability fits: the runner runs an ability while noting is off or
// on a breather, keeps the notes an ability had when it fails, and shows it the open list, what
// came from the catch-up and what is due on a day. Every item is invented.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Ability, ListItem } from '@uuli/contract';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('abilities');

const { memory } = await import('@uuli/memory');
const { runAbilities } = await import('#lib/server/abilities/run.ts');

const NOW = new Date(2026, 10, 24, 14, 0);
const HOUR = 3_600_000;

/** A stand-in ability that notes one line, for a runner row that needs one. */
const standIn: Ability = {
  id: 'test.stand-in',
  title: 'Stand-in',
  runs: { everyMinutes: 15 },
  run: async () => [{ id: 'test.stand-in:one', text: 'Bring the umbrella' }]
};
const noted = async () =>
  (await (await memory()).notes(NOW)).filter((n) => n.ability === standIn.id).map((n) => n.id);

test('an ability runs while noting is off and during a breather', async () => {
  const mem = await memory();
  await mem.setSetting('watch', { on: false, pausedUntil: null, aiSort: false });
  await mem.setNotes(standIn.id, []);
  await runAbilities(NOW, [standIn]);
  assert.deepEqual(await noted(), ['test.stand-in:one']);

  await mem.setSetting('watch', {
    on: true,
    pausedUntil: new Date(NOW.getTime() + HOUR).toISOString(),
    aiSort: false
  });
  await mem.setNotes(standIn.id, []);
  await runAbilities(NOW, [standIn]);
  assert.deepEqual(await noted(), ['test.stand-in:one']);
});

test('a failing ability keeps its last notes and says so in the log', async (t) => {
  const mem = await memory();
  const id = 'test.kept-notes';
  const works: Ability = {
    id,
    title: 'Kept notes',
    runs: { everyMinutes: 15 },
    run: async () => [{ id: 'test.kept-notes:one', text: 'Bring the umbrella' }]
  };
  const fails: Ability = {
    ...works,
    run: async () => {
      throw new Error('the list could not be read');
    }
  };
  await runAbilities(NOW, [works]);
  const logged = t.mock.method(console, 'error', () => {});

  await runAbilities(NOW, [fails]);

  const kept = (await mem.notes(NOW)).filter((n) => n.ability === id);
  assert.deepEqual(
    kept.map((n) => n.id),
    ['test.kept-notes:one']
  );
  assert.ok(logged.mock.calls.some((c) => String(c.arguments[0]).includes(id)));
});

test('an ability sees which list items came from the catch-up, and which are due on a day', async () => {
  const mem = await memory();
  const inThree = new Date(NOW.getTime() + 3 * HOUR).toISOString();
  await mem.db.query(
    `insert into keepers (id, kind, title, due, due_day, committed, status, found, catchup) values
     ('k-catchup', 'ask', 'Lend Ada the field guide', null, null, false, 'open', now(), true),
     ('k-timed', 'promise', 'Send Ada the tide charts', $1, null, false, 'open', now(), false),
     ('k-day', 'promise', 'Post the seed packets', null, '2026-11-25', false, 'open', now(), false)`,
    [inThree]
  );
  let seen: ListItem[] = [];
  const looks: Ability = {
    id: 'test.looks',
    title: 'Looks',
    runs: { everyMinutes: 15 },
    run: async (ctx) => {
      seen = await ctx.list();
      return [];
    }
  };

  await runAbilities(NOW, [looks]);

  const by = new Map(seen.map((item) => [item.id, item]));
  assert.equal(by.get('k-catchup')?.catchup, true);
  assert.equal(by.get('k-timed')?.catchup, false);
  assert.deepEqual(by.get('k-timed')?.due, { at: inThree });
  // An item due on a day is due on that day, never at an instant the zone could move.
  assert.deepEqual(by.get('k-day')?.due, { day: '2026-11-25' });
  assert.equal(by.get('k-catchup')?.due, null);
});
