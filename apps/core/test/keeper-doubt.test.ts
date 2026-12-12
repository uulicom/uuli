// A list item whose newest history line is a question shows that question, dated or not.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { doubtOf } from '../src/lib/keepers/types.ts';

const at = '2026-12-01T10:00:00.000Z';
const day = 'Which day? It was said as Saturday, but 21 Dec is a Monday.';

test('the newest doubt line is the question, with or without a date', () => {
  const k = {
    ask_again: true,
    status: 'open' as const,
    history: [
      { at, change: 'Heard in Messages' },
      { at, change: day, doubt: 'day' as const }
    ]
  };
  assert.deepEqual(doubtOf(k), { kind: 'day', line: day });
  const done = 'Maybe done: you told Ines "sent it"';
  assert.deepEqual(doubtOf({ ...k, history: [{ at, change: done, doubt: 'done' as const }] }), {
    kind: 'done',
    line: done
  });
});

test('no question once it is answered, done, or a later line came after it', () => {
  const history = [{ at, change: day, doubt: 'day' as const }];
  assert.equal(doubtOf({ ask_again: false, status: 'open', history }), null);
  assert.equal(doubtOf({ ask_again: true, status: 'done', history }), null);
  assert.equal(
    doubtOf({
      ask_again: true,
      status: 'open',
      history: [...history, { at, change: 'Moved to 20 Dec' }]
    }),
    null
  );
});
