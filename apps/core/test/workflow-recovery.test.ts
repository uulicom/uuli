import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { useThrowawayHome } from './home.ts';
import type { StepState } from '#lib/server/live/journal.ts';

const folder = useThrowawayHome('review-starting-files');
const { hashOf } = await import('#lib/server/live/journal.ts');
const { reviewedEdits } = await import('#lib/server/workflows/recovery.ts');

const tree = { folder, initial: 'base' };
const script = '{"scripts":{"test":"node --test"}}';
const current = new Map([
  ['body.txt', 'last'],
  ['package.json', script],
  ['tail.txt', 'unchanged']
]);
const expected = hashOf(
  JSON.stringify([
    'base',
    [
      ['body.txt', 'first'],
      ['tail.txt', 'unchanged']
    ]
  ])
);
const images = new Map(['first', 'middle'].map((text) => [hashOf(text), Buffer.from(text)]));
function change(name: string, before: string | null, after: string) {
  return {
    chat: 'worker',
    kind: before === null ? 'create' : 'edit',
    path: join(folder, name),
    before: before === null ? null : hashOf(before),
    after: hashOf(after),
    done: true,
    ok: true,
    undone: false
  } as StepState;
}
const writes = [
  change('body.txt', 'first', 'middle'),
  change('package.json', null, script),
  change('body.txt', 'middle', 'last')
];
function review(rows: StepState[], read = (id: string): Buffer | null => images.get(id) ?? null) {
  return reviewedEdits(tree, current, expected, new Set(['worker']), rows, read);
}
test('a review reconstructs earlier text, creations and repeated edits without changing files', () => {
  const files = review(writes);
  assert.deepEqual(
    files?.map(({ name, before, text }) => [name, before, text]),
    [
      ['body.txt', 'first', 'last'],
      ['package.json', null, script]
    ]
  );
  assert.match(files![1].why!, /scripts/);
  assert.equal(current.get('body.txt'), 'last');
  assert.equal(current.size, 3);
});
test('unverified, unrelated and missing history cannot supply a review', () => {
  for (const different of [
    { chat: 'another' },
    { done: false },
    { ok: false },
    { undone: true },
    { path: join(folder, 'elsewhere.txt') },
    { after: hashOf('not on disk') }
  ]) {
    assert.equal(review([...writes.slice(0, 2), { ...writes[2], ...different }]), undefined);
  }
  assert.equal(
    review(writes, () => null),
    undefined
  );
  assert.equal(
    review(writes, () => Buffer.from('wrong contents')),
    undefined
  );
  assert.equal(review(writes.slice(1)), undefined);
});
