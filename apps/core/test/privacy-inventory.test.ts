import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('the published sharing inventory matches the current gate', () => {
  execFileSync(process.execPath, [
    fileURLToPath(new URL('../../../scripts/privacy.mjs', import.meta.url)),
    '--check'
  ]);
});
