import { test } from 'node:test';
import assert from 'node:assert/strict';
import { composing, emojiKey } from '../src/routes/hud/input.ts';

test('WebKit composition keys remain with the IME', () => {
  assert.equal(composing({ keyCode: 229, isComposing: false }), true);
  assert.equal(composing({ keyCode: 13, isComposing: true }), true);
  assert.equal(composing({ keyCode: 13, isComposing: false }), false);
});

test('only complete forwarded emoji keys need explicit insertion', () => {
  const base = {
    cancelable: true,
    defaultPrevented: false,
    isComposing: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    keyCode: 0
  };
  for (const key of ['😘', '🦁', '👩🏽‍💻', '❤️']) assert.ok(emojiKey({ ...base, key }));
  for (const data of [
    { key: 'a' },
    { key: '😃', isComposing: true },
    { key: '🐱', ctrlKey: true },
    { key: '🐱', keyCode: 229 },
    { key: '🦁', defaultPrevented: true }
  ]) {
    assert.equal(emojiKey({ ...base, ...data }), false);
  }
});
