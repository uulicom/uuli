// The replay's pure parts: reading a merged report's gaps, the tester's lines, and picking what to
// send again. Run with: node --test tools/blind/replay.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  clockAfter,
  gapPeople,
  gapSections,
  pickChats,
  pickTasks,
  tally,
  typedLines,
  verdictOf,
  type OldChat,
  type PersonMap
} from './replay.ts';

const REPORT = `# Merged report

## 3. Fix before launch

### 3.1 Answers come back empty (still)
Ability: other. Hit by: Ada, Ben.

- Steps.

### 3.2 Lists drift (new)
Hit by: Ben.

## 4. Enable next

### 4.1 Decks (still)
Hit by: Cleo.

## 5. Setup gaps
Not a gap.
`;

test('reads every numbered gap with the text under it, and nothing after the last', () => {
  const g = gapSections(REPORT);
  assert.deepEqual(
    g.map((x) => x.number),
    ['3.1', '3.2', '4.1']
  );
  assert.equal(g[0].title, 'Answers come back empty (still)');
  assert.match(g[0].body, /Hit by: Ada, Ben/);
  assert.doesNotMatch(g[2].body, /Not a gap/);
});

test("names a gap's people from gaps.json by its title, or none when it is not there", () => {
  const [first, second] = gapSections(REPORT);
  const json = [{ title: 'Answers come back empty', people: ['Ada', 'Ben'] }];
  assert.deepEqual(gapPeople(first, json), ['Ada', 'Ben']);
  assert.equal(gapPeople(second, json), null);
});

test("keeps only the tester's own lines, in the order they were kept", () => {
  const lines = [
    { role: 'uuli' as const, text: 'Hello', created_at: '2026-01-01T10:00:02Z' },
    { role: 'you' as const, text: 'second', created_at: '2026-01-01T10:00:03Z' },
    { role: 'you' as const, text: 'first', created_at: '2026-01-01T10:00:01Z' },
    { role: 'you' as const, text: '  ', created_at: '2026-01-01T10:00:04Z' }
  ];
  assert.deepEqual(typedLines(lines), ['first', 'second']);
});

const chat = (id: string, started: string, typed = ['hi']): OldChat => ({
  id,
  title: id,
  context: null,
  started,
  typed,
  lines: []
});

test('picks the tasks a gap names, and the chats of those tasks, oldest first', () => {
  const map: PersonMap = {
    chats: [['b'], ['a', 'b'], ['c']],
    gaps: { '3.1': [1], '3.3': [2] },
    lines: { a: 1, b: 1, c: 1 }
  };
  assert.deepEqual(pickTasks(map, 3, []), [0, 1, 2]);
  assert.deepEqual(pickTasks(map, 3, ['3.1']), [1]);
  assert.deepEqual(pickTasks(map, 3, ['3.9']), []);
  const chats = [
    chat('b', '2026-01-01T11:00:00Z'),
    chat('a', '2026-01-01T10:00:00Z'),
    chat('c', '2026-01-01T12:00:00Z'),
    chat('empty', '2026-01-01T09:00:00Z', [])
  ];
  assert.deepEqual(
    pickChats(chats, map, [1], false).map((c) => c.id),
    ['a', 'b']
  );
  assert.deepEqual(
    pickChats(chats, map, [1], true).map((c) => c.id),
    ['a', 'b', 'c']
  );
});

test("reads only the brief's four verdicts, with not possible as wrong", () => {
  assert.equal(verdictOf('done'), 'done');
  assert.equal(verdictOf('Partly'), 'partly');
  assert.equal(verdictOf('not possible'), 'wrong');
  assert.equal(verdictOf('mostly'), null);
  assert.deepEqual(tally(['done', 'done', 'wrong', null]), { done: 2, partly: 0, wrong: 1 });
});

test("starts the person's clock a minute after the run's last time", () => {
  assert.equal(
    clockAfter(['2026-12-07T20:23:54.977Z', 'nonsense', '2026-12-07T20:11:00.000Z']),
    '2026-12-07T20:24:54.977Z'
  );
  assert.equal(clockAfter([]), null);
});
