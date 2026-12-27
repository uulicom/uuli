import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkGlib } from '../scripts/check-glib.ts';

test('Linux rejects affected GLib versions even alongside a fixed version', () => {
  const app = { name: 'uuli', version: '0.0.1' };
  const fixed = { name: 'glib', version: '0.20.0' };
  checkGlib([app, fixed]);
  for (const version of ['0.15.0', '0.18.5', '0.19.9']) {
    const old = { name: 'glib', version };
    assert.throws(() => checkGlib([app, old]), /GHSA-wrw7-89jp-8q8g/);
    assert.throws(() => checkGlib([app, fixed, old]), /GHSA-wrw7-89jp-8q8g/);
  }
  assert.throws(() => checkGlib([app]), /Missing GLib/);
  assert.throws(() => checkGlib([fixed]), /Missing desktop/);
});
