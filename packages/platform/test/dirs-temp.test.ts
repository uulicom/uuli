// The everyday folders when the temp folder the registry export needs is unusable. In a file of
// its own, so the process has not read the registry before this test runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { os, userFolder, type UserFolderKind } from '../src/index.ts';

/** Each folder's usual name under the home folder on Windows. */
const USUAL: [UserFolderKind, string][] = [
  ['desktop', 'Desktop'],
  ['documents', 'Documents'],
  ['downloads', 'Downloads'],
  ['pictures', 'Pictures'],
  ['music', 'Music'],
  ['videos', 'Videos']
];

test(
  'with no usable temp folder each folder falls back under home, and a later call reads the registry',
  { skip: os === 'win32' ? false : 'the registry is on Windows only' },
  async () => {
    const saved = { TEMP: process.env.TEMP, TMP: process.env.TMP };
    const missing = join(tmpdir(), `uuli-no-such-temp-${process.pid}`);
    process.env.TEMP = missing;
    process.env.TMP = missing;
    try {
      assert.equal(await userFolder('documents'), join(homedir(), 'Documents'));
    } finally {
      process.env.TEMP = saved.TEMP;
      process.env.TMP = saved.TMP;
    }
    // Windows writes the usual folders as %USERPROFILE%\..., so a USERPROFILE that is not the
    // home folder moves them away from the fallback; a moved folder is away from it already.
    // Every folder still at its fallback would mean the failure was kept.
    const env = { ...process.env, USERPROFILE: 'Q:\\Elsewhere' };
    const found = await Promise.all(USUAL.map(([kind]) => userFolder(kind, { env })));
    assert.notDeepEqual(
      found,
      USUAL.map(([, name]) => join(homedir(), name))
    );
  }
);
