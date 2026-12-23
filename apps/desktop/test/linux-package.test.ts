import assert from 'node:assert/strict';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { packageModes } from '../scripts/bundle-linux.ts';

test('Linux installers pull in the desktop, accessibility and WebKit recording dependencies', () => {
  const config = new URL('../src-tauri/tauri.packages.conf.json', import.meta.url);
  const { deb, rpm } = JSON.parse(readFileSync(config, 'utf8')).bundle.linux;
  // Without the D-Bus and cairo typelibs, PyGObject can import gi while Atspi and GTK fail.
  for (const dep of [
    'bubblewrap',
    'python3-gobject',
    'gobject-introspection',
    'at-spi2-core',
    'libsecret',
    'gstreamer1-plugins-good',
    'gstreamer1-plugins-bad-free'
  ]) {
    assert.ok(rpm.depends.includes(dep), dep);
  }
  for (const dep of [
    'bubblewrap',
    'python3-gi',
    'gir1.2-gtk-3.0',
    'gir1.2-atspi-2.0',
    'libsecret-tools',
    'gstreamer1.0-plugins-good',
    'gstreamer1.0-plugins-bad'
  ]) {
    assert.ok(deb.depends.includes(dep), dep);
  }
});

test(
  'Linux packages can be run by a normal user and never chmod a linked target',
  { skip: process.platform === 'win32' },
  (t) => {
    const tmp = mkdtempSync(join(tmpdir(), 'uuli-stage-'));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    const stage = join(tmp, 'stage');
    const voice = join(stage, 'server/packages/models/assets/pocket-tts/linux-' + process.arch);
    mkdirSync(voice, { recursive: true, mode: 0o700 });
    const mode = (file: string) => statSync(file).mode & 0o777;
    const program = join(voice, 'pocket-tts');
    const node = join(stage, 'node');
    const data = join(stage, 'server/server.js');
    const outside = join(tmp, 'outside');
    for (const file of [node, data, program, outside]) writeFileSync(file, '', { mode: 0o600 });
    packageModes(stage);
    assert.equal(mode(program), 0o755);
    assert.equal(mode(node), 0o755);
    assert.equal(mode(data), 0o644);
    assert.equal(mode(voice), 0o755);
    chmodSync(outside, 0o600);
    symlinkSync(outside, join(stage, 'link'));
    assert.throws(() => packageModes(stage), /link/);
    assert.equal(mode(outside), 0o600);
  }
);

test('generated installer pins only the exact native package bytes and version', async (t) => {
  const { installer } = await import('../scripts/bundle-linux.ts');
  const dir = mkdtempSync(join(tmpdir(), 'uuli-pkg-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'Uuli_0.0.17_arm64.deb');
  writeFileSync(file, 'abc');
  const script = await installer('0.0.17', [file]);
  assert.match(script, /expected=ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad/);
  assert.doesNotMatch(script, /@(VERSION|DIGESTS)@|--nogpgcheck|--allow-unauthenticated/);
  await assert.rejects(installer('0.0.18', [file]));
  await assert.rejects(installer('0.0.17;exit', [file]));
});
