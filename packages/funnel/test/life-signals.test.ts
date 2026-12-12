// The facts the life buckets are found from (2026-12-04): who owns a repo where it is hosted, the
// profiles a browser names and the account each is signed in to, and the labels on the person's
// own addresses. Every name here is invented.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { remoteOwner } from '../src/scanners/git.ts';
import { profileNames } from '../src/scanners/browser.ts';
import { contactLabel } from '../src/messages/read.ts';

test("a remote's host and owner, in every way git writes one", () => {
  assert.deepEqual(remoteOwner('git@github.com:Harbor-Robotics/tidewatch.git'), {
    host: 'github.com',
    owner: 'Harbor-Robotics'
  });
  assert.deepEqual(remoteOwner('https://gitlab.com/robinvale/site'), {
    host: 'gitlab.com',
    owner: 'robinvale'
  });
  assert.deepEqual(remoteOwner('ssh://git@git.example.org:2222/kiln-co/glaze.git'), {
    host: 'git.example.org',
    owner: 'kiln-co'
  });
  assert.equal(remoteOwner('/Volumes/backup/site.git'), null);
  assert.equal(remoteOwner('../site'), null);
});

test("a browser's profiles: the person's own names and signed-in accounts only", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'uuli-profiles-'));
  try {
    writeFileSync(
      join(dir, 'Local State'),
      JSON.stringify({
        profile: {
          info_cache: {
            // The browser marks the names it gave itself; any other name is the person's own.
            Default: {
              name: 'Person 1',
              user_name: 'robin.vale@gmail.com',
              is_using_default_name: true
            },
            'Profile 1': { name: 'Harbor', user_name: '', is_using_default_name: false },
            'Profile 2': { name: 'Profile 2', user_name: '', is_using_default_name: true },
            'Profile 3': {
              name: 'Your Chrome',
              user_name: 'not an email',
              is_using_default_name: true
            },
            'Profile 4': { name: 'Default', user_name: '' }
          }
        }
      })
    );
    const got = await profileNames(dir);
    assert.deepEqual(Object.fromEntries(got), {
      Default: { name: null, account: 'robin.vale@gmail.com' },
      'Profile 1': { name: 'Harbor', account: null },
      'Profile 4': { name: 'Default', account: null }
    });
    assert.equal((await profileNames(join(dir, 'missing'))).size, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Contacts' stored labels read as words", () => {
  assert.equal(contactLabel('_$!<Home>!$_'), 'Home');
  assert.equal(contactLabel('_$!<Work>!$_'), 'Work');
  assert.equal(contactLabel('PO Box'), 'PO Box');
  assert.equal(contactLabel(null), 'Other');
});
