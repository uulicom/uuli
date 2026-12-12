import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { manifest, verifyUpdate } from '../scripts/mac-update.mjs';

test('an updater signature binds the archived app, version and key', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'uuli-update-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const name = 'Uuli-0.0.2-macOS-arm64-999-1.app.tar.gz',
    file = join(dir, name);
  const cli = createRequire(import.meta.url).resolve('@tauri-apps/cli/tauri.js');
  const run = (args: string[], env = {}) =>
    execFileSync(process.execPath, [cli, 'signer', ...args], {
      encoding: 'utf8',
      env: { ...process.env, ...env }
    });
  const keys = () => run(['generate', '--ci', '-p', 'fixture']).match(/^[A-Za-z0-9+/=]{140,}$/gm)!;
  const [secret, pub] = keys();
  writeFileSync(file, 'synthetic app');
  run(['sign', '--app-version', '0.0.2', file], {
    TAURI_SIGNING_PRIVATE_KEY: secret,
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: 'fixture'
  });
  const sig = readFileSync(file + '.sig', 'utf8').trim();
  await verifyUpdate(file, '0.0.2', sig, pub);
  const update = manifest('0.0.2', name, sig);
  assert.equal(
    update.platforms['darwin-aarch64'].url,
    'https://github.com/uulicom/uuli/releases/download/v0.0.2/' + name
  );
  assert.throws(() => manifest('0.0.3', name, sig));
  await assert.rejects(verifyUpdate(file, '0.0.3', sig, pub));
  await assert.rejects(verifyUpdate(file, '0.0.2', sig, keys()[1]));
  writeFileSync(file, 'altered');
  await assert.rejects(verifyUpdate(file, '0.0.2', sig, pub));
});
