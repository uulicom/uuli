import assert from 'node:assert/strict';
import { test } from 'node:test';
import { board, matching, offer, suggestion } from '#lib/keepers/list-board.ts';
import { SECTIONS, type ListSection } from '#lib/keepers/order-types.ts';
import type { ListView } from '#lib/keepers/views.ts';
import type { KeeperView } from '#lib/keepers/types.ts';

const task = (id: string, fields: Partial<KeeperView> = {}) =>
  ({
    id,
    title: id,
    kind: 'remember',
    status: 'open',
    due: null,
    due_day: null,
    history: [],
    ...fields
  }) as KeeperView;
function arrange(entries: Partial<Record<ListSection, KeeperView[]>>) {
  const sections = Object.fromEntries(
    SECTIONS.map((section) => [
      section,
      (entries[section] ?? []).map((k) => ({ k, p: { section } }))
    ])
  );
  return board({ sections } as unknown as ListView<KeeperView>, [], new Date(2026, 11, 12, 12));
}
test('each task has one home, dates include scheduled tasks and search never repeats them', () => {
  const rows = arrange({
    'on-it': [task('books'), task('late books', { due_day: '2026-12-11' })],
    dates: [task('dinner', { kind: 'plan', due_day: '2026-12-13' })],
    unsure: [task('maybe')],
    waiting: [task('question')],
    theirs: [task('waiting')]
  });
  assert.deepEqual(
    rows.mine.map((r) => r.k.id),
    ['late books', 'books']
  );
  assert.deepEqual(
    rows.dates.map((r) => r.k.id),
    ['late books', 'dinner']
  );
  assert.deepEqual(
    rows.requests.map((r) => r.k.id),
    ['question', 'maybe']
  );
  assert.deepEqual(
    rows.waiting.map((r) => r.k.id),
    ['waiting']
  );
  assert.deepEqual(
    matching(rows, 'requests', 'BOOKS', false, () => true).map((r) => r.k.id),
    ['late books', 'books']
  );
});
test('a specific offer stands out, generic plans stay available on demand', () => {
  const personal = task('books');
  const question = task('Can you bring the books?', { kind: 'ask', who: 'Sam' });
  const rows = arrange({ 'on-it': [personal, question] });
  assert.equal(offer(personal), 'Make a plan');
  assert.equal(suggestion(question), 'Draft a reply');
  assert.deepEqual(
    matching(rows, 'mine', '', true, (k) => !!suggestion(k)).map((r) => r.k.id),
    [question.id]
  );
  assert.equal(offer({ ...question, unsure: true }), '');
});
