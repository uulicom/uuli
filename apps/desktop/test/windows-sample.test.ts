import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { clearSample, sampleProfile } from '../scripts/windows-sample.mjs';

test('sample cleanup removes a Windows cache junction and leaves its target alone', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'uuli-sample-clear-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, 'sample');
  const outside = join(dir, 'outside');
  const cache = join(root, 'Garden club', 'AppData/Local/Microsoft/Windows/INetCache');
  mkdirSync(cache, { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(outside, 'keep.txt'), 'other folder');
  symlinkSync(outside, join(cache, 'Content.IE5'), 'junction');
  clearSample(root);
  assert.ok(!existsSync(root));
  assert.equal(readFileSync(join(outside, 'keep.txt'), 'utf8'), 'other folder');
});

test('Windows sample has a fresh data folder, no inherited sign-in and only fictional sources', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'uuli-sample-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = sampleProfile(root);
  for (const key of [
    'UULI_HOME',
    'UULI_SCAN_HOME',
    'WEBVIEW2_USER_DATA_FOLDER',
    'APPDATA',
    'LOCALAPPDATA',
    'HOME',
    'USERPROFILE',
    'TEMP',
    'TMP'
  ] as const) {
    assert.ok(env[key].startsWith(root + sep), key);
  }
  assert.notEqual(env.UULI_HOME, env.UULI_SCAN_HOME);
  assert.equal(env.UULI_SANDBOX, '1');
  assert.equal(env.UULI_NO_WATCH, '1');
  assert.equal(env.UULI_WINDOWS_SAMPLE, '1');
  assert.equal(env.UULI_PORT, '4688');
  assert.ok(!Object.keys(env).some((key) => /CLAUDE|CODEX|TOKEN|API_KEY|NODE_OPTIONS/.test(key)));
  assert.match(
    readFileSync(join(env.UULI_SCAN_HOME, 'Documents', 'Café Garden Project.txt'), 'utf8'),
    /watering can/
  );
  for (const [file, table, n] of [
    ['Microsoft/Edge/User Data/Default/History', 'visits', 6],
    ['Microsoft/Windows/Notifications/wpndatabase.db', 'Notification', 2]
  ] as const) {
    const db = new DatabaseSync(join(env.LOCALAPPDATA, file), { readOnly: true });
    try {
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ' + table).get()?.n, n);
      if (table === 'visits') {
        const active = db
          .prepare(
            'SELECT COUNT(DISTINCT visit_time / 60000000) AS minutes FROM visits WHERE (transition & 0x20000000) != 0 AND visit_duration > 0'
          )
          .get();
        assert.equal(active?.minutes, 6);
      }
    } finally {
      db.close();
    }
  }
});
