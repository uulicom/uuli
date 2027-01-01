import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { manifest, verifyUpdate } from '../scripts/mac-update.mjs';
import { draftAssets } from '../scripts/desktop-draft.mjs';
import { addPlatforms } from '../scripts/desktop-update.mjs';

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
  const alpha = '0.0.25-alpha.1';
  const alphaName = 'Uuli-' + alpha + '-macOS-arm64-999-1.app.tar.gz';
  const alphaFile = join(dir, alphaName);
  writeFileSync(alphaFile, 'synthetic alpha');
  run(['sign', '--app-version', alpha, alphaFile], {
    TAURI_SIGNING_PRIVATE_KEY: secret,
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: 'fixture'
  });
  const alphaSig = readFileSync(alphaFile + '.sig', 'utf8').trim();
  await verifyUpdate(alphaFile, alpha, alphaSig, pub);
  await assert.rejects(verifyUpdate(alphaFile, '0.0.25', alphaSig, pub));
  assert.equal(manifest(alpha, alphaName, alphaSig).version, alpha);
  assert.throws(() => manifest('0.0.25', alphaName, alphaSig));
  const installers = draftAssets('0.0.2', '999-1').slice(0, -1);
  const signatures: Record<string, string> = {};
  for (const name of installers) {
    const path = join(dir, name);
    writeFileSync(path, 'synthetic installer');
    run(['sign', '--app-version', '0.0.2', path], {
      TAURI_SIGNING_PRIVATE_KEY: secret,
      TAURI_SIGNING_PRIVATE_KEY_PASSWORD: 'fixture'
    });
    signatures[name] = readFileSync(path + '.sig', 'utf8').trim();
  }
  const combine = (map = signatures) => addPlatforms(dir, '0.0.2', '999-1', map, update, pub);
  const latest = await combine();
  assert.deepEqual(latest.platforms['darwin-aarch64'], update.platforms['darwin-aarch64']);
  const targets = [
    'windows-x86_64-nsis',
    'windows-aarch64-nsis',
    'linux-x86_64-deb',
    'linux-x86_64-rpm',
    'linux-aarch64-deb',
    'linux-aarch64-rpm'
  ];
  assert.equal(Object.keys(latest.platforms).length, 7);
  for (const [index, target] of targets.entries()) {
    assert.equal(
      latest.platforms[target].url,
      'https://github.com/uulicom/uuli/releases/download/v0.0.2/' + installers[index]
    );
    assert.equal(latest.platforms[target].signature, signatures[installers[index]]);
  }
  await assert.rejects(combine({}), /Missing installer/);
  // Even identical bytes cannot use another architecture's signature.
  await assert.rejects(
    combine({ ...signatures, [installers[0]]: signatures[installers[1]] }),
    /Unexpected updater/
  );
  writeFileSync(join(dir, installers[0]), 'changed after signing');
  await assert.rejects(combine(), /Invalid updater/);
  assert.throws(() => manifest('0.0.3', name, sig));
  await assert.rejects(verifyUpdate(file, '0.0.3', sig, pub));
  await assert.rejects(verifyUpdate(file, '0.0.2', sig, keys()[1]));
  writeFileSync(file, 'altered');
  await assert.rejects(verifyUpdate(file, '0.0.2', sig, pub));
});
