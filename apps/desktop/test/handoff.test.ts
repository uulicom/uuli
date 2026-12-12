// What the build job hands the signing job: the three parts and nothing else. Invented folders,
// no real build.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { PROGRAMS, STAGE, pack, strays, unpack } from '../scripts/handoff.ts';

let work: string;
let built: string;
let signing: string;
let tar: string;

function put(root: string, path: string, text = 'x', mode = 0o644): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text, { mode });
}

const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');

/** A build job's folder with the three parts, and a signing job's with its own scripts. */
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'uuli-handoff-'));
  built = join(work, 'built');
  signing = join(work, 'signing');
  tar = join(work, 'out', 'built.tar');
  put(built, `${STAGE}/apps/core/build/index.js`, 'the core');
  put(built, `${STAGE}/bin/uuli-calendar`, 'a helper', 0o755);
  put(built, PROGRAMS[0], 'node', 0o755);
  put(built, PROGRAMS[1], 'the shell', 0o755);
  put(built, 'scripts/sign.ts', 'not the real script');
  put(signing, 'scripts/sign.ts', 'the real script');
});
afterEach(() => rmSync(work, { recursive: true, force: true }));

test('the three parts cross, with their permissions, and nothing else does', async () => {
  const sha = await pack(built, tar);
  assert.equal(sha, hash(tar));
  await unpack(signing, tar, sha);

  assert.equal(readFileSync(join(signing, STAGE, 'apps/core/build/index.js'), 'utf8'), 'the core');
  assert.equal(readFileSync(join(signing, PROGRAMS[1]), 'utf8'), 'the shell');
  assert.ok(statSync(join(signing, STAGE, 'bin/uuli-calendar')).mode & 0o100);
  assert.ok(statSync(join(signing, PROGRAMS[0])).mode & 0o100);
  assert.equal(readFileSync(join(signing, 'scripts/sign.ts'), 'utf8'), 'the real script');
  assert.deepEqual(readdirSync(signing).sort(), ['scripts', 'src-tauri', 'stage']);
});

test('a tar that is not the one the build named is refused', async () => {
  await pack(built, tar);
  await assert.rejects(unpack(signing, tar, 'a'.repeat(64)), /not the build's a{64}/);
  assert.ok(!existsSync(join(signing, 'stage')));
});

test('a tar that would replace a script is refused, and the script is untouched', async () => {
  execFileSync('tar', ['-cf', tar.replace('out/', ''), '-C', built, STAGE, ...PROGRAMS, 'scripts']);
  const evil = tar.replace('out/', '');
  await assert.rejects(
    unpack(signing, evil, hash(evil)),
    /a path the signing job does not take: scripts\//
  );
  assert.equal(readFileSync(join(signing, 'scripts/sign.ts'), 'utf8'), 'the real script');
  assert.ok(!existsSync(join(signing, 'stage')));
});

test('a link where a program should be is refused', async () => {
  rmSync(join(built, PROGRAMS[0]));
  symlinkSync('/usr/bin/true', join(built, PROGRAMS[0]));
  const sha = await pack(built, tar);
  await assert.rejects(unpack(signing, tar, sha), /node-aarch64-apple-darwin is not a plain file/);
  assert.ok(!existsSync(join(signing, 'stage')));
  assert.deepEqual(readdirSync(signing), ['scripts']);
});

test('a build with a part missing is not packed, and parts already there are not replaced', async () => {
  const sha = await pack(built, tar);
  put(signing, `${STAGE}/old.txt`);
  await assert.rejects(unpack(signing, tar, sha), /stage\/server is already here/);
  rmSync(join(built, PROGRAMS[1]));
  await assert.rejects(pack(built, tar), /Nothing to pack at src-tauri\/target/);
});

test('only the stage, Node and the shell are not strays', () => {
  const listing = [
    'stage/server/',
    'stage/server/apps/core/build/index.js',
    PROGRAMS[0],
    PROGRAMS[1],
    'stage/other/file',
    'stage/server/../../scripts/sign.ts',
    '/etc/passwd',
    'src-tauri/Entitlements.release.plist',
    `${PROGRAMS[1]}.d`,
    ''
  ].join('\n');
  assert.deepEqual(strays(listing), [
    'stage/other/file',
    'stage/server/../../scripts/sign.ts',
    '/etc/passwd',
    'src-tauri/Entitlements.release.plist',
    `${PROGRAMS[1]}.d`
  ]);
});
