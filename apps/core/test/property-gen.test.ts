// The offline property scaffolding (`test/property/gen.ts`): the same seed gives the same cases,
// a failure names its seed and case, and every generated shape is one `@uuli/contract` allows.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CHANGE_CALLERS,
  CHANGE_KINDS,
  ITEM_ANSWERS,
  ITEM_STATUSES,
  READER_GROUPS
} from '@uuli/contract';
import {
  forAll,
  genConsentCase,
  genItemChange,
  genItemState,
  genRuleAnswers,
  PropertyFailed,
  rng,
  seedOf,
  wilson
} from './property/gen.ts';

const SEED = seedOf('property-gen');

test('the same seed draws the same numbers; a fork is its own stream', () => {
  const a = rng(42);
  const b = rng(42);
  const drawn = Array.from({ length: 20 }, () => a.next());
  assert.deepEqual(
    drawn,
    Array.from({ length: 20 }, () => b.next())
  );
  assert.ok(drawn.every((x) => x >= 0 && x < 1));
  assert.notDeepEqual(rng(42).fork('x').next(), rng(42).fork('y').next());
  assert.equal(rng(42).fork('x').next(), rng(42).fork('x').next());
  const r = rng(SEED);
  for (let i = 0; i < 200; i++) {
    const n = r.int(3, 7);
    assert.ok(Number.isInteger(n) && n >= 3 && n <= 7);
  }
  assert.deepEqual([...r.shuffle([1, 2, 3, 4, 5])].sort(), [1, 2, 3, 4, 5]);
});

test('a failing property names its seed and case, so it can be run again alone', async () => {
  await assert.rejects(
    forAll(
      SEED,
      50,
      (r) => r.int(0, 9),
      (n) => n < 9 || 'drew a nine'
    ),
    (e: unknown) =>
      e instanceof PropertyFailed && e.seed === SEED && e.why === 'drew a nine' && e.input === 9
  );
  await forAll(
    SEED,
    50,
    (r) => r.int(0, 9),
    (n) => n <= 9
  );
});

test('the Wilson range is the one the blind run gives', () => {
  assert.deepEqual(wilson(0, 0), { rate: 0, low: 0, high: 1 });
  const w = wilson(8, 10);
  assert.equal(w.rate, 0.8);
  assert.ok(Math.abs(w.low - 0.4902) < 0.001 && Math.abs(w.high - 0.9433) < 0.001);
  assert.equal(wilson(10, 10).high, 1);
});

test('every generated item, change, rule and consent case fits the contract', async () => {
  const ids = ['k-a', 'k-b', 'k-c'];
  await forAll(
    SEED,
    300,
    (r) => ({
      state: genItemState(r),
      change: genItemChange(r, ids, 'please move the kiln booking to friday'),
      rule: genRuleAnswers(r),
      consent: genConsentCase(r)
    }),
    ({ state, change, rule, consent }) => {
      if (!ITEM_ANSWERS.includes(state.answer)) return `answer ${state.answer}`;
      if (!ITEM_STATUSES.includes(state.status)) return `status ${state.status}`;
      if (!state.title) return 'no title';
      if (change.item !== 'new' && !ids.includes(change.item)) return `item ${change.item}`;
      if (!Object.keys(change.after).length) return 'a change that changes nothing';
      if (!'please move the kiln booking to friday'.includes(change.because))
        return `because "${change.because}" is not in what was typed`;
      if (!rule.what) return 'a rule with no topic';
      if (!rule.people.groups.every((g) => READER_GROUPS.includes(g))) return 'reader group';
      const c = consent.input;
      if (!CHANGE_CALLERS.includes(c.caller) || !CHANGE_KINDS.includes(c.kind)) return 'caller';
      if (consent.from === 'typed' && c.because !== undefined && !c.typed.includes(c.because))
        return 'typed because not in typed';
      if (consent.from === 'none' && c.because !== undefined) return 'none with a because';
      if ((consent.from === 'quoted' || consent.from === 'fenced') && c.typed.includes(c.because!))
        return 'quoted because inside typed';
      return true;
    }
  );
});
