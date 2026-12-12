// read_day and app_time take the days the chat's AI gives, as ISO dates, and read no words. For any
// wording put where a day goes, nothing is read and Uuli says why. For the same typed days the same
// days come back, and changing one day changes them. Every word is invented.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { addDays, dayOf, daysBetween, startOfDay, type Day } from '@uuli/contract';
import { anyWording, forAll, seedOf, type Rng } from './property/gen.ts';

const root = mkdtempSync(join(tmpdir(), 'uuli-read-day-'));
const savedEnv = { HOME: process.env.HOME, UULI_HOME: process.env.UULI_HOME };
process.env.HOME = join(root, 'home');
process.env.UULI_HOME = join(root, 'uuli');
mkdirSync(process.env.HOME, { recursive: true });
after(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(root, { recursive: true, force: true });
});

const { pastDaysBetween, PAST_SPAN_DAYS } = await import('../src/lib/server/recall/past.ts');
const { periodBetween, EVERYTHING } = await import('../src/lib/server/apptime/period.ts');

const SEED = seedOf('read-day-property');
const RUNS = 300;
// Saturday 5 December 2026, 9:30 am, local time.
const NOW = new Date(2026, 11, 5, 9, 30);
const TODAY = dayOf(NOW);

/** A day from `lo` to `hi` days from today. */
const dayNear = (r: Rng, lo: number, hi: number): Day => addDays(TODAY, r.int(lo, hi));

test('any wording where a day goes is refused, in words, for both tools', async () => {
  await forAll(
    SEED,
    RUNS,
    (r) => ({ words: anyWording(r), day: dayNear(r, -20, 0), first: r.next() < 0.5 }),
    ({ words, day, first }) => {
      const read = first ? { from: words, to: day } : { from: day, to: words };
      const past = pastDaysBetween(read, NOW);
      const apps = periodBetween(read, NOW);
      if (typeof past !== 'string') return `read_day read days from "${words}"`;
      if (typeof apps !== 'string') return `app_time read a period from "${words}"`;
      return true;
    }
  );
});

test('read_day gives exactly the typed days, up to a week, never a day ahead', async () => {
  await forAll(
    SEED,
    RUNS,
    (r) => {
      const from = dayNear(r, -30, 2);
      return { from, to: addDays(from, r.int(0, 9)) };
    },
    ({ from, to }) => {
      const got = pastDaysBetween({ from, to }, NOW);
      const n = daysBetween(from, to) + 1;
      if (to > TODAY || n > PAST_SPAN_DAYS) return typeof got === 'string' || 'not refused';
      if (typeof got === 'string') return `refused: ${got}`;
      const want = Array.from({ length: n }, (_, i) => addDays(from, i));
      assert.deepEqual(got.days, want);
      // The same typed days, again: the same answer.
      assert.deepEqual(pastDaysBetween({ from, to }, NOW), got);
      // One day earlier: other days.
      const moved = pastDaysBetween({ from: addDays(from, -1), to: addDays(to, -1) }, NOW);
      assert.ok(typeof moved !== 'string' && moved.days[0] === addDays(from, -1));
      return true;
    }
  );
});

test('read_day narrows one day by its hours and refuses hours across days or out of order', () => {
  const one = pastDaysBetween({ from: '2026-12-04', hours: [12, 17] }, NOW);
  assert.ok(typeof one !== 'string');
  assert.deepEqual(one.hours, [12, 17]);
  for (const hours of [
    [17, 12],
    [-1, 5],
    [3, 25]
  ] as [number, number][])
    assert.equal(typeof pastDaysBetween({ from: '2026-12-04', hours }, NOW), 'string');
  assert.equal(
    typeof pastDaysBetween({ from: '2026-12-03', to: '2026-12-04', hours: [12, 17] }, NOW),
    'string'
  );
});

test('app_time counts the typed days whole, stops at now and keeps the weekdays given', async () => {
  await forAll(
    SEED,
    RUNS,
    (r) => {
      const from = dayNear(r, -90, 3);
      return {
        from,
        to: addDays(from, r.int(0, 60)),
        weekdays: r.next() < 0.4 ? r.pickN([0, 1, 2, 3, 4, 5, 6], r.int(1, 3)) : undefined,
        byMonth: r.next() < 0.3
      };
    },
    ({ from, to, weekdays, byMonth }) => {
      const got = periodBetween({ from, to, ...(weekdays ? { weekdays } : {}), byMonth }, NOW);
      if (from > TODAY) return typeof got === 'string' || 'a day ahead was not refused';
      if (typeof got === 'string') return `refused: ${got}`;
      assert.equal(got.from.getTime(), startOfDay(from).getTime());
      const end = startOfDay(addDays(to, 1));
      assert.equal(got.to.getTime(), Math.min(end.getTime(), NOW.getTime()));
      assert.deepEqual(got.weekdays, weekdays);
      assert.equal(got.byMonth, byMonth ? true : undefined);
      return true;
    }
  );
});

test('app_time for everything starts at the first day Uuli has, and other fields are checked too', () => {
  const all = periodBetween({ everything: true }, NOW);
  assert.ok(typeof all !== 'string');
  assert.equal(all.label, EVERYTHING);
  assert.equal(all.to.getTime(), NOW.getTime());
  assert.equal(typeof periodBetween({ from: '2026-12-01', weekdays: [7] }, NOW), 'string');
  assert.equal(typeof periodBetween({ from: '2026-12-04', to: '2026-12-01' }, NOW), 'string');
});
