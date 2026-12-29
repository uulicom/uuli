// Register a disposable profile with the real discovery path. Tests replace
// the provider runner, so no credentials or external calls are needed.
import { mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
const home = process.env.UULI_SCAN_HOME!;
const profileDir = join(home, '.claude'),
  bin = join(home, 'bin');
mkdirSync(profileDir);
mkdirSync(bin);
writeFileSync(join(profileDir, 'settings.json'), '{}');
writeFileSync(join(bin, 'claude'), '', { mode: 0o700 });
process.env.PATH = bin + delimiter + process.env.PATH;
export const agent = { cli: 'claude' as const, profileDir };
