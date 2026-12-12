// A page a chat reads holds by line, says each hold's kind and count, and gives the page's address
// (P7 of the durable plan). The detectors are unchanged, and nothing they held before is let out: a
// key or code split over lines still holds its whole part. Every page and value here is made up.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useThrowawayHome } from './home.ts';

useThrowawayHome('page-holds');

const { holdLines, heldNote } = await import('../src/lib/server/live/pages.ts');

const never = () => false;

test('a line shaped like a key is held alone; the rest of the part is kept', () => {
  const part =
    'Setup guide\nSet the token: ghp' + '_Q7rT2mVx9LpK4sW8nB3cY6dF1hJ5gA0eZ\nThen run the build.';
  const h = holdLines(part, never);
  assert.equal(h.text, 'Setup guide\nThen run the build.');
  assert.deepEqual(h.held, { key: 1, code: 0, rule: 0 });
});

test('a code split over lines holds its whole part, as before', () => {
  const part = 'Your Parcelo verification code is\n482913\nIt expires in 10 minutes.';
  const h = holdLines(part, never);
  assert.equal(h.text, null);
  assert.equal(h.held.code, 3);
});

test('a line a rule names is held as the rule', () => {
  const h = holdLines('Opening hours\nThe kiln repair fund\nContact us', (t) => /kiln/.test(t));
  assert.equal(h.text, 'Opening hours\nContact us');
  assert.deepEqual(h.held, { key: 0, code: 0, rule: 1 });
});

test('the hold says its kinds and counts and the address, never the words', () => {
  const said = heldNote({ key: 2, code: 1, rule: 0 }, 'https://docs.example.test/setup');
  assert.match(said!, /3 lines/);
  assert.match(
    said!,
    /2 lines that look like a key or password and 1 line that looks like a sign-in code/
  );
  assert.match(said!, /https:\/\/docs\.example\.test\/setup$/);
  assert.equal(heldNote({ key: 0, code: 0, rule: 0 }, 'https://x.test'), null);
});
