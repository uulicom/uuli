import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as platform from '@uuli/platform';
import { useThrowawayHome } from './home.ts';

const root = useThrowawayHome('linux-reports');
const home = join(root, 'login');
mock.module('@uuli/platform', {
  exports: {
    ...platform,
    os: 'linux',
    userFolder: (kind: platform.UserFolderKind) =>
      platform.userFolder(kind, { os: 'linux', home, env: { XDG_CONFIG_HOME: root } })
  }
});
const { saveReport } = await import('#lib/server/diagnostic-export.ts');

test('Linux exports to the configured XDG downloads folder', async () => {
  mkdirSync(join(home, 'Descargas'));
  writeFileSync(join(root, 'user-dirs.dirs'), 'XDG_DOWNLOAD_DIR="$HOME/Descargas"\n');
  const bytes = Buffer.from('sample report');
  const file = await saveReport(bytes);
  assert.deepEqual(readFileSync(join(home, 'Descargas', file)), bytes);
});
