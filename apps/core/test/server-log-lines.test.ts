import assert from 'node:assert/strict';
import test from 'node:test';
import { filterLogLines, serverLogLines } from '../src/lib/chats/server-log-lines.ts';

test('colored output keeps its words, resets and line numbers across multiple lines', () => {
  const lines = serverLogLines(
    '\x1b[1;31mFirst\nSecond\x1b[0m normal\n\x1b[2mquiet\x1b[22m\n\x1b[93mLook here\x1b[m',
    17
  );
  assert.deepEqual(
    lines.map((l) => l.number),
    [18, 19, 20, 21]
  );
  assert.deepEqual(
    lines.map((l) => l.level),
    ['Errors', 'Errors', 'All', 'Warnings']
  );
  assert.deepEqual(lines[1].parts, [
    { text: 'Second', style: 'font-bold text-status-danger-label' },
    { text: ' normal', style: '' }
  ]);
  assert.equal(lines[2].parts[0].style, 'text-content-muted');
  assert.equal(lines[3].parts[0].style, 'text-status-caution-label');
  assert.equal(lines.map((l) => l.text).join('\n'), 'First\nSecond normal\nquiet\nLook here');
});

test('format sequences cannot inject style, extra links or markup', () => {
  const [line] = serverLogLines(
    '\x1b]8;;https://outside.invalid\x07<img src=x>\x1b]8;;\x1b\\\x1b[38;2;31;33;2msafe',
    0,
    4620
  );
  assert.equal(line.text, '<img src=x>safe');
  assert.equal(line.level, 'All');
  assert.ok(line.parts.every((p) => !p.style && !p.path));
});

test('links only target a ready local port and safe paths, even with a colored port', () => {
  const addresses =
    'Local http://localhost:\x1b[1m4620\x1b[22m/dir/index.html or http://127.0.0.1:4620';
  const [line] = serverLogLines(addresses, 0, 4620);
  assert.deepEqual(
    line.parts.filter((p) => p.path).map((p) => p.path),
    ['/dir/index.html', '/']
  );
  assert.equal(line.parts.map((p) => p.text).join(''), line.text);
  assert.ok(serverLogLines(addresses, 0)[0].parts.every((p) => !p.path));
  for (const address of [
    'https://localhost:4620/',
    'http://localhost:4600/',
    'http://localhost:4620@outside.invalid/',
    'http://127.0.0.1:4620//outside.invalid',
    'http://localhost:4620/../admin',
    'http://localhost:4620/%2e%2e',
    'http://localhost:4620/?q=test',
    'http://outside.invalid:4620/'
  ])
    assert.ok(
      serverLogLines(address, 0, 4620)[0].parts.every((p) => !p.path),
      address
    );
});

test('search, severity and local clear work together after the oldest lines roll out', () => {
  const lines = serverLogLines(
    'Error: startup\n[warn] config\nTypeError: CONFIG\nDeprecated config\nconfig saved',
    1999
  );
  const matching = filterLogLines(lines, 'Errors', ' config ', 2000);
  assert.deepEqual(
    matching.map((l) => l.number),
    [2002]
  );
  assert.deepEqual(
    filterLogLines(lines, 'Warnings', '', 2000).map((l) => l.number),
    [2001, 2003]
  );
  assert.equal(filterLogLines(lines, 'All', '', 2004).length, 0);
  assert.equal(filterLogLines(lines, 'All', '', 0).length, 5);
});

test('clean build summaries are not failures and extended SGR arguments stay inert', () => {
  const lines = serverLogLines(
    '0 errors and 0 warnings\n0 errors, 2 warnings\n\x1b[38;5;31mReady\x1b[0m',
    0
  );
  assert.deepEqual(
    lines.map((l) => l.level),
    ['All', 'Warnings', 'All']
  );
});
