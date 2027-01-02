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

test('bulk and individual offered chats review the folder before sending Auto', () => {
  const read = (file: string) =>
    readFileSync(new URL('../src/lib/chats/' + file, import.meta.url), 'utf8');
  const picker = read('ModePicker.svelte');
  assert.match(picker, /scope=1&folder=' \+ encodeURIComponent\(folder\)/);
  assert.match(picker, /next\.scope\.direct/);
  const offers = read('ChatOffers.svelte');
  const controls = offers.split('<ModePicker').slice(1);
  assert.equal(controls.length, 2);
  for (const control of controls) {
    const props = control.split('/>')[0];
    assert.match(props, /\{folder\}/);
    assert.match(props, /onchange=\{\(mode, scope\)/);
    assert.match(props, /row\.review = \{ profile: profile\.id, mode, folder, scope \}/);
  }
  assert.match(offers, /choice\.mode === 'auto' \? row\.review\?\.scope : undefined/);
  assert.match(offers, /await startChat\([\s\S]*?\breviewed,/);
});
