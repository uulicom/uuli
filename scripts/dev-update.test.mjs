import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changes, receipts, requireBaseline, whenIdle } from './dev-update.mjs';

const id = 'abcdef12-0123456789';
const next = 'bb12bb12-9876543210';
const active = { id };
const report = {
  id,
  overlay: null,
  report: ['Windows', 'Mac', 'Ubuntu', 'Fedora'].map((name) => ({
    name,
    ok: true,
    result: name + ' · ' + id.slice(-10) + (name === 'Windows' ? ' [hot]' : '')
  }))
};

test('review includes losses as well as edits and additions', () => {
  assert.deepEqual(changes({ a: 'a', b: 'b', c: 'c' }, { a: 'a', c: 'new', d: 'd' }), [
    'D b',
    'M c',
    'A d'
  ]);
});

test('four current receipts are required, including native or hot Windows labels', () => {
  requireBaseline(id, active, active, report);
  assert.equal(receipts(id, active, active, report).filter((r) => r.ok).length, 4);
  assert.throws(() => requireBaseline(id, { id: next }, active, report));
  assert.throws(() => requireBaseline(id, active, { id: next }, report));
  assert.throws(() => requireBaseline(id, active, active, { ...report, id: next }));
  assert.throws(() => requireBaseline(id, active, active, { ...report, overlay: 'different' }));
  for (const rows of [
    report.report.slice(1),
    [...report.report, report.report[0]],
    [{ ...report.report[0], ok: false }, ...report.report.slice(1)],
    [{ ...report.report[0], result: 'Windows · ' + next.slice(-10) }, ...report.report.slice(1)]
  ])
    assert.throws(() => requireBaseline(id, active, active, { ...report, report: rows }));
});

test('only the desktop that was busy repeats, with a bounded wait', async () => {
  const busy = Error('Dev has active work or could not confirm idle. Retry when idle.');
  const waits = [];
  const wait = async (ms) => waits.push(ms);
  let tries = 0;
  const result = await whenIdle(async () => {
    if (!tries++) throw busy;
    return 'verified';
  }, wait);
  assert.equal(result, 'verified');
  assert.deepEqual(waits, [30000]);
  waits.length = 0;
  await assert.rejects(
    whenIdle(() => {
      throw busy;
    }, wait),
    /active work/
  );
  assert.deepEqual(waits, [30000, 30000, 30000]);
  waits.length = 0;
  await assert.rejects(
    whenIdle(() => {
      throw Error('disk full');
    }, wait),
    /disk full/
  );
  assert.deepEqual(waits, []);
});
