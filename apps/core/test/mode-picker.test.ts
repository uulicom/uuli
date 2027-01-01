import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('mode review lets Confirm own the modal so a second dialog cannot block clicks', () => {
  const source = readFileSync(
    new URL('../src/lib/chats/ModePicker.svelte', import.meta.url),
    'utf8'
  );
  const review = source.split('{#if pending}')[1];
  assert.match(review, /<Confirm\b/);
  assert.doesNotMatch(review, /<dialog\b/);
});
