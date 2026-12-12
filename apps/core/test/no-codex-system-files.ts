// Codex's two config files for the whole Mac are never this Mac's in a test. On import, this
// points them at paths that do not exist, so no Codex argv a test sees depends on what is in
// /etc/codex. A test that gives Codex a file of its own puts these back when it is done. Every
// test file that installs a CLI runner loads this, through the runner helpers or itself.
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CODEX_SYSTEM_CONFIG } from '../src/lib/server/agent-tools.ts';

// Never created: a folder per test process, so no other run can make it exist.
const none = join(tmpdir(), `uuli-no-etc-${process.pid}`);

export const NO_CODEX_SYSTEM_FILES = {
  managed: join(none, 'managed_config.toml'),
  system: join(none, 'config.toml')
};

Object.assign(CODEX_SYSTEM_CONFIG, NO_CODEX_SYSTEM_FILES);
