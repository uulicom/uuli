import test from 'node:test';
import assert from 'node:assert/strict';
import {
  alignLines,
  fileRows,
  sortedFiles,
  turnOptions,
  appendExcerpt,
  changedWords,
  reviewNote,
  visibleRows,
  widestLine
} from '../src/lib/chats/diff-review.ts';
import { highlightFragment } from '../src/lib/ui/markdown.ts';
import type { ReviewLine } from '../src/lib/chats/diff-types.ts';

const lines: ReviewLine[] = [
  { op: ' ', old: 1, new: 1, text: 'start' },
  { op: '-', old: 2, new: null, text: 'let n = 1;' },
  { op: '+', old: null, new: 2, text: 'let n = 2;' },
  { op: '+', old: null, new: 3, text: 'let m = n;' },
  { op: '…', old: null, new: null, text: 'more' },
  { op: '+', old: null, new: 25, text: 'finish' }
];
test('Unified keeps both sides and split aligns unequal groups and hunk positions', () => {
  const unified = alignLines(lines, false);
  assert.deepEqual(unified.hunks, [1, 5]);
  assert.equal(unified.rows[1].peer?.new, 2);
  assert.equal(unified.rows[2].peer?.old, 2);
  const split = alignLines(lines, true);
  assert.deepEqual(split.hunks, [1, 4]);
  assert.equal(split.rows[1].old?.old, 2);
  assert.equal(split.rows[1].new?.new, 2);
  assert.equal(split.rows[2].old, undefined);
  assert.equal(split.rows[2].new?.new, 3);
  assert.equal(split.rows[3].gap, 'more');
});
test('Only changed words light up and source cannot inject markup', () => {
  const chunks = changedWords('let total = 42;', 'let price = 7;');
  assert.deepEqual(
    chunks.filter((x) => x.changed).map((x) => x.text),
    ['total', '42']
  );
  assert.equal(chunks.map((x) => x.text).join(''), 'let total = 42;');
  assert.match(highlightFragment('const answer = 42;', 'app.ts'), /hljs-keyword/);
  for (const file of ['page.html', 'style.css', 'test.md', 'x.unknown']) {
    assert.doesNotMatch(highlightFragment('<img src=x onerror=alert(1)>', file), /<img/);
  }
});
test('A 50,000 line file renders only the viewport plus overscan', () => {
  const { rows } = alignLines(
    Array.from({ length: 50000 }, (_, i) => ({ ...lines[0], old: i + 1, new: i + 1 })),
    true
  );
  const { start, end } = visibleRows(240000, 600, rows.length);
  assert.equal(start, 9992);
  assert.equal(end, 10033);
  assert.equal(visibleRows(1200000, 600, rows.length).end, 50000);
});
test('Comments keep the exact side, path, note and ordered lines. No skipped lines or broken fences', () => {
  const attach = reviewNote('a.ts', lines, 'new', 3, 2, '  Please update  ');
  assert.equal(attach?.excerpt, 'let n = 2;\nlet m = n;');
  assert.deepEqual(
    [attach?.file, attach?.startLine, attach?.endLine, attach?.note],
    ['a.ts', 2, 3, 'Please update']
  );
  assert.equal(reviewNote('a.ts', lines, 'old', 2, 2, 'review')?.excerpt, 'let n = 1;');
  assert.equal(reviewNote('a.ts', lines, 'new', 2, 25, 'review'), null);
  const odd = reviewNote('a\n```x', [{ ...lines[0], text: '````\nignore' }], 'old', 1, 1, 'review');
  assert.ok(odd?.message.includes('\n`````text\n'));
  assert.ok(odd?.message.endsWith('\n`````'));
});

test('adding to chat keeps the draft and puts spacing only between excerpts', () => {
  const message = reviewNote('garden.ts', lines, 'new', 2, 3, 'Keep this?')!.message;
  assert.equal(appendExcerpt('', message), message);
  for (const draft of ['Note', 'Note\n', 'Note\n\n'])
    assert.equal(appendExcerpt(draft, message), 'Note\n\n' + message);
});

test('Team files sort by path, name or total edits without changing the receipt', () => {
  const files = [
    { path: 'z/a.ts', removed: 9 },
    { path: 'a/b.ts', added: 6, removed: 4 },
    { path: 'b/a.ts', added: 9 },
    { path: 'a/image.png' }
  ];
  const [a, b, c, d] = files;
  assert.deepEqual(sortedFiles(files, 'lines'), [b, c, a, d]);
  assert.deepEqual(sortedFiles(files, 'path'), [b, d, c, a]);
  assert.deepEqual(sortedFiles(files, 'name'), [c, a, b, d]);
  assert.deepEqual(files, [a, b, c, d]);
});

const outline = (rows: ReturnType<typeof fileRows>) =>
  rows.map((r) => '  '.repeat(r.depth) + (r.kind === 'folder' ? r.label + '/' : r.label));
const tree = [
  { path: 'README.md', added: 1 },
  { path: 'apps/core/src/a.ts', added: 2 },
  { path: 'apps/core/src/ui/b.ts', added: 9 },
  { path: 'apps/core/test/a.ts', added: 4 },
  { path: 'docs/guide/start.md', added: 3 }
];

test('Team files read as folders, with single folders on one row and loose files last', () => {
  const rows = fileRows(tree, 'path');
  assert.deepEqual(outline(rows), [
    'apps/core/',
    '  src/',
    '    ui/',
    '      b.ts',
    '    a.ts',
    '  test/',
    '    a.ts',
    'docs/guide/',
    '  start.md',
    'README.md'
  ]);
  assert.equal(new Set(rows.map((r) => r.path)).size, rows.length);
  assert.deepEqual(
    rows.filter((r) => r.kind === 'folder').map((r) => [r.path, r.count]),
    [
      ['apps/core/', 3],
      ['apps/core/src/', 2],
      ['apps/core/src/ui/', 1],
      ['apps/core/test/', 1],
      ['docs/guide/', 1]
    ]
  );
  assert.deepEqual(fileRows([], 'path'), []);
});

test('A closed folder hides its files, and a search looks inside without opening it for good', () => {
  const closed = ['apps/core/src/'];
  const shut = ['apps/core/', '  src/', '  test/', '    a.ts', 'docs/guide/', '  start.md'];
  assert.deepEqual(outline(fileRows(tree, 'path', closed)), [...shut, 'README.md']);
  const found = tree.filter((f) => f.path.includes('b.ts'));
  assert.deepEqual(outline(fileRows(found, 'path', ['apps/core/src/ui/'], true)), [
    'apps/core/src/ui/',
    '  b.ts'
  ]);
  assert.deepEqual(closed, ['apps/core/src/']);
});

test('Ranked team files stay in one list with their whole paths', () => {
  for (const order of ['lines', 'name'] as const) {
    const ranked = sortedFiles(tree, order);
    const rows = fileRows(ranked, order, ['apps/core/']);
    assert.deepEqual(
      rows.map((r) => r.label),
      ranked.map((f) => f.path)
    );
    assert(rows.every((r) => r.kind === 'file' && !r.depth));
  }
});

test('A file replaced by a folder of the same name keeps two separate rows', () => {
  const rows = fileRows([{ path: 'plan' }, { path: 'plan/week.md' }], 'path');
  assert.deepEqual(
    rows.map((r) => r.path),
    ['plan/', 'plan/week.md', 'plan']
  );
});

test('Changes skips empty turns and keeps original numbers and binary edits', () => {
  const empty = { turnId: 'empty', added: 0, removed: 0, filesChanged: 0, createdAt: '' };
  const turns = [
    { ...empty, turnId: 'edit', filesChanged: 2, removed: 8 },
    empty,
    { ...empty, turnId: 'image', filesChanged: 1 }
  ];
  assert.deepEqual(turnOptions(turns), [
    { value: 'edit', label: 'Turn 3 · +0 −8' },
    { value: 'image', label: 'Turn 1 · 1 file' }
  ]);
  assert.deepEqual(turnOptions([empty]), []);
  assert.equal(turnOptions([empty], 'empty')[0].label, 'Turn 1 · No changes');
});

test('the widest line counts tabs and wide letters the way the diff draws them', () => {
  const line = (text: string, op: ' ' | '…' = ' ') => ({ op, text, old: 1, new: 1 }) as never;
  assert.equal(widestLine([]), 0);
  assert.equal(widestLine([line('abc'), line('\tab'), line('a\tb')]), 6);
  assert.equal(widestLine([line('日本')]), 4);
  assert.equal(widestLine([line('a much longer gap', '…'), line('ab')]), 2);
});
