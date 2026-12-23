import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import * as platform from '@uuli/platform';
import { useThrowawayHome } from './home.ts';

const root = useThrowawayHome('windows-reports');
const local = join(root, 'login', 'Downloads');
const redirected = join(root, 'Shared downloads');
mkdirSync(local);
mkdirSync(redirected);
let downloads = redirected;
mock.module('@uuli/platform', {
  exports: {
    ...platform,
    os: 'win32',
    userFolder: async (kind: string) => {
      assert.equal(kind, 'downloads');
      return downloads;
    }
  }
});
const { saveReport } = await import('#lib/server/diagnostic-export.ts');

test('the Windows report appears in the Downloads folder File Explorer shows', async () => {
  const bytes = Buffer.from('sample report');
  const file = await saveReport(bytes);
  assert.match(file, /^Uuli-diagnostics-[\da-f-]+\.zip$/);
  assert.deepEqual(readFileSync(join(redirected, file)), bytes);
  assert.deepEqual(readdirSync(local), []);
});

test('a directory link in place of Downloads cannot redirect a report', async () => {
  downloads = join(root, 'Other downloads');
  symlinkSync(local, downloads, 'junction');
  await assert.rejects(saveReport(Buffer.from('sample')), /Downloads unavailable/);
  assert.deepEqual(readdirSync(local), []);
});
