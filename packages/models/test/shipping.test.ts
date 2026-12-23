// The release's model fetch: only the files shipping.json names, each with its pinned size and
// SHA-256, never a voice, and only into an empty folder. No network: the download is a stand-in
// that copies small tars made here.
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  badEntries,
  fetchShipping,
  readManifest,
  shippingNames,
  type Download,
  type ShippingManifest
} from '../scripts/shipping.ts';

let work: string;
let release: string;
let assets: string;

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'uuli-shipping-test-'));
  release = join(work, 'release');
  assets = join(work, 'assets');
  mkdirSync(release);
});
afterEach(() => rmSync(work, { recursive: true, force: true }));

/** Makes <release>/<name> holding these files, and returns its manifest entry. */
function tar(name: string, files: Record<string, string>) {
  const from = join(work, `in-${name}`);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(from, path)), { recursive: true });
    writeFileSync(join(from, path), text);
  }
  const file = join(release, name);
  execFileSync('tar', ['-cf', file, '-C', from, ...readdirSync(from)]);
  const sha256 = createHash('sha256').update(readFileSync(file)).digest('hex');
  return { name, bytes: statSync(file).size, sha256, holds: name };
}

/** A release with two model tars and the test voice's tar beside them. */
function fakeRelease(): ShippingManifest {
  const models = tar('models.tar', { 'Xenova/small/model.onnx': 'weights' });
  const tts = tar('pocket-tts.tar', {
    'pocket-tts/darwin-arm64/pocket-tts': 'program',
    'pocket-tts/win32-x64/pocket-tts.exe': 'program',
    'pocket-tts/model/model.safetensors': 'model'
  });
  tar('voice-testing-only.tar', { 'pocket-tts/voices/uuli.safetensors': 'a voice' });
  return {
    tag: 'models-test',
    assets: [models, tts],
    never: ['voice-testing-only.tar'],
    speechFiles: {}
  };
}

/** Copies what was asked for, and records the ask. */
function downloader(asked: string[] = []): Download {
  return (_tag, names, into) => {
    asked.push(...names);
    for (const name of names) copyFileSync(join(release, name), join(into, name));
  };
}

test('it fetches the named files, leaves the voice and other systems out, and stamps the tag', async () => {
  const manifest = fakeRelease();
  const asked: string[] = [];
  await fetchShipping({ manifest, assets, download: downloader(asked) });

  assert.deepEqual(asked, ['models.tar', 'pocket-tts.tar']);
  assert.equal(readFileSync(join(assets, 'Xenova/small/model.onnx'), 'utf8'), 'weights');
  assert.ok(existsSync(join(assets, 'pocket-tts/darwin-arm64/pocket-tts')));
  assert.ok(!existsSync(join(assets, 'pocket-tts/win32-x64')));
  assert.ok(!existsSync(join(assets, 'pocket-tts/voices')));
  const stamp = JSON.parse(readFileSync(join(assets, 'RELEASE.json'), 'utf8'));
  assert.equal(stamp.tag, 'models-test');
  assert.deepEqual(stamp.files, ['models.tar', 'pocket-tts.tar']);
});

test('Windows keeps only the reviewed x64 speech engine on both architectures', async () => {
  await fetchShipping({
    manifest: fakeRelease(),
    assets,
    download: downloader(),
    target: 'win32-x64'
  });
  assert.ok(existsSync(join(assets, 'pocket-tts/win32-x64/pocket-tts.exe')));
  assert.ok(!existsSync(join(assets, 'pocket-tts/darwin-arm64')));
  assert.ok(!existsSync(join(assets, 'pocket-tts/voices')));
});

test('Windows tar listings accept CRLF but refuse drive names, backslashes and alternate streams', () => {
  const bad = ['C:/outside', '..\\outside', 'dir/notes:stream'];
  assert.deepEqual(badEntries(['good/file', ...bad, ''].join('\r\n')), bad);
});

test('it refuses a file whose SHA-256 is not the pinned one', async () => {
  const manifest = fakeRelease();
  manifest.assets[0].sha256 = 'a'.repeat(64);
  await assert.rejects(
    fetchShipping({ manifest, assets, download: downloader() }),
    /models\.tar does not match its SHA-256 in shipping\.json\. Nothing was unpacked\./
  );
  assert.ok(!existsSync(assets));
});

test('it refuses a file whose size is not the pinned one', async () => {
  const manifest = fakeRelease();
  manifest.assets[0].bytes += 1;
  await assert.rejects(
    fetchShipping({ manifest, assets, download: downloader() }),
    /models\.tar is \d+ bytes/
  );
  assert.ok(!existsSync(assets));
});

test('it refuses a downloaded file that shipping.json does not name', async () => {
  const manifest = fakeRelease();
  const everything: Download = (_tag, _names, into) => {
    for (const name of readdirSync(release)) copyFileSync(join(release, name), join(into, name));
  };
  await assert.rejects(
    fetchShipping({ manifest, assets, download: everything }),
    /voice-testing-only\.tar is not in shipping\.json/
  );
  assert.ok(!existsSync(assets));
});

test('it refuses a manifest that names a file on the never list, before any download', async () => {
  const manifest = fakeRelease();
  manifest.assets.push({
    name: 'voice-testing-only.tar',
    bytes: 1,
    sha256: 'b'.repeat(64),
    holds: 'a voice'
  });
  const asked: string[] = [];
  await assert.rejects(
    fetchShipping({ manifest, assets, download: downloader(asked) }),
    /voice-testing-only\.tar is on the never list/
  );
  assert.deepEqual(asked, []);
});

test('it refuses a listed tar that holds a voice, even with the right SHA-256', async () => {
  const manifest = fakeRelease();
  manifest.assets[1] = tar('pocket-tts.tar', {
    'pocket-tts/darwin-arm64/pocket-tts': 'program',
    'pocket-tts/voices/uuli.safetensors': 'a voice'
  });
  await assert.rejects(
    fetchShipping({ manifest, assets, download: downloader() }),
    /pocket-tts\.tar holds a voice/
  );
  assert.ok(!existsSync(assets));
});

test('it refuses a file that was not downloaded', async () => {
  const manifest = fakeRelease();
  const none: Download = () => {};
  await assert.rejects(
    fetchShipping({ manifest, assets, download: none }),
    /models\.tar, pocket-tts\.tar was not downloaded/
  );
});

test('it refuses an assets folder that already holds files', async () => {
  const manifest = fakeRelease();
  mkdirSync(join(assets, 'pocket-tts', 'voices'), { recursive: true });
  const asked: string[] = [];
  await assert.rejects(
    fetchShipping({ manifest, assets, download: downloader(asked) }),
    /already holds files/
  );
  assert.deepEqual(asked, []);
});

test('a voice folder, an absolute path and a path that climbs out are bad tar entries', () => {
  const listing = [
    'pocket-tts/model/model.safetensors',
    'pocket-tts/voices/',
    'x/voices/uuli.safetensors',
    '/etc/passwd',
    'a/../../b',
    'uuli/invoices/readme.txt'
  ].join('\n');
  assert.deepEqual(badEntries(listing), [
    'pocket-tts/voices/',
    'x/voices/uuli.safetensors',
    '/etc/passwd',
    'a/../../b'
  ]);
});

test('the tracked shipping.json pins every file and never names the test voice', () => {
  const manifest = readManifest();
  const names = shippingNames(manifest);
  assert.ok(manifest.never.includes('voice-testing-only.tar'));
  assert.deepEqual(
    names.filter((name) => /voice/i.test(name)),
    ['uuli-voice-7ebb3578.tar']
  );
  for (const asset of manifest.assets) assert.ok(asset.bytes > 0);
  for (const [path, hash] of Object.entries(manifest.speechFiles)) {
    if (path.split('/').includes('voices'))
      assert.equal(path, 'pocket-tts/voices/uuli.safetensors');
    assert.match(hash, /^[0-9a-f]{64}$/);
  }
});

test('only the pinned voice in its own archive is accepted', async () => {
  const path = 'pocket-tts/voices/uuli.safetensors';
  const name = 'uuli-voice-12345678.tar';
  const input = join(work, 'approved');
  mkdirSync(dirname(join(input, path)), { recursive: true });
  writeFileSync(join(input, path), 'approved');
  const file = join(release, name);
  execFileSync('tar', ['-cf', file, '-C', input, path], {
    env: { ...process.env, COPYFILE_DISABLE: '1' }
  });
  const m = fakeRelease();
  m.assets.push({
    name,
    holds: 'voice',
    bytes: statSync(file).size,
    sha256: createHash('sha256').update(readFileSync(file)).digest('hex')
  });
  m.speechFiles[path] = '0'.repeat(64);
  await assert.rejects(
    fetchShipping({ manifest: m, download: downloader(), assets }),
    /Unexpected Pocket TTS voice/
  );
  assert.equal(existsSync(assets), false);
  m.speechFiles[path] = createHash('sha256').update('approved').digest('hex');
  await fetchShipping({ manifest: m, download: downloader(), assets });
  assert.equal(readFileSync(join(assets, path), 'utf8'), 'approved');
});
