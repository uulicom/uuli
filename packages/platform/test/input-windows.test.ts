import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browserWindow, elapsedInputMs, idleMs } from '../src/actions/front-windows.ts';

test('last input accounts for the 32-bit tick counter wrapping and small clock skew', () => {
  assert.equal(elapsedInputMs(300_020, 20), 300_000);
  assert.equal(elapsedInputMs(32, 0xffff_fff0), 48);
  assert.equal(elapsedInputMs(55, 56), 0);
});

test('a browser is recognized by display name or program name', () => {
  assert.equal(browserWindow('Microsoft Edge', 'unknown.exe'), true);
  assert.equal(browserWindow('Navigateur', 'msedge.exe'), true);
  assert.equal(browserWindow('Firefox', 'firefox.exe'), true);
  assert.equal(browserWindow('Knowledge', 'notes.exe'), false);
});

test(
  'Windows reports time since input for this session',
  { skip: process.platform !== 'win32' },
  async () => {
    const ms = await idleMs();
    assert.ok(ms !== null && Number.isInteger(ms) && ms >= 0);
  }
);
