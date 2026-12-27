import assert from 'node:assert/strict';
import { test } from 'node:test';
import { board, matching, offer, suggestion, taskOverview, toDo } from '#lib/keepers/list-board.ts';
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
test('only the empty, unfiltered To Do board invites the first task', () => {
  const blank = arrange({});
  const view = { tab: 'mine', filter: 'All', query: '', help: false, changes: 0 } as const;
  assert.deepEqual(taskOverview(blank, view), {
    counts: { mine: 0, requests: 0, history: 0 },
    firstTask: true
  });
  for (const update of [
    { query: 'not found' },
    { query: ' ' },
    { filter: 'Scheduled' },
    { help: true },
    { tab: 'requests' },
    { tab: 'history' },
    { changes: 1 }
  ] as const) {
    assert.equal(taskOverview(blank, { ...view, ...update }).firstTask, false);
  }
  for (const section of SECTIONS) {
    const rows = arrange({ [section]: [task('return the books')] });
    assert.equal(taskOverview(rows, view).firstTask, false, section);
  }
  const archived = { ...blank, history: arrange({ 'on-it': [task('books')] }).mine };
  assert.equal(taskOverview(archived, view).firstTask, false);
});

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

test('a date does not accept a request and filters never double-count work', () => {
  const rows = arrange({
    'on-it': [task('a', { due_day: '2026-12-15' }), task('b'), task('c')],
    waiting: [task('undecided', { due_day: '2026-12-12' })],
    theirs: [task('helper', { waiting_on: 'Kai', due_day: '2026-12-16' })],
    dates: [task('trip', { kind: 'plan', due_day: '2026-12-13' })]
  });
  const flags = {
    a: { priority: -1, started: false },
    b: { priority: 0, started: true },
    c: { priority: 1, started: false }
  };
  assert.deepEqual(
    taskOverview(rows, {
      tab: 'mine',
      query: 'nothing',
      filter: 'Waiting',
      help: false,
      changes: 2
    }).counts,
    { mine: 5, requests: 1, history: 2 }
  );
  assert.deepEqual(
    toDo(rows, flags).map((r) => r.k.id),
    ['c', 'b', 'helper', 'trip', 'a']
  );
  assert.deepEqual(
    toDo(rows, flags, 'In progress').map((r) => r.k.id),
    ['b']
  );
  assert.deepEqual(
    toDo(rows, flags, 'Waiting').map((r) => r.k.id),
    ['helper']
  );
  assert.deepEqual(
    toDo(rows, flags, 'Scheduled').map((r) => r.k.id),
    ['trip', 'a', 'helper']
  );
});
