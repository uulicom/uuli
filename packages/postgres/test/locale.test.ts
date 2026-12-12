// The text locale: C.UTF-8 where the Mac has it, the same table by another name where it does not.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { textLocale } from '../src/locale.ts';

test('a Mac with C.UTF-8 uses it', () => {
  assert.equal(
    textLocale('darwin', (p) => p === '/usr/share/locale/C.UTF-8'),
    'C.UTF-8'
  );
});

test('a Mac without it, like macOS 14, uses en_US.UTF-8', () => {
  assert.equal(
    textLocale('darwin', () => false),
    'en_US.UTF-8'
  );
});

test('another system keeps C.UTF-8', () => {
  assert.equal(
    textLocale('win32', () => false),
    'C.UTF-8'
  );
});
