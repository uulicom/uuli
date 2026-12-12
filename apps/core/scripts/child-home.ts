// The one way a script points its own process at a folder of its own, not part of the app: every
// script that runs Uuli on a persona or a throwaway memory calls `childHome` before it imports
// anything that reaches memory or the home readers. It imports nothing of the app, so calling it
// first never loads a module that reads these settings too early.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { memorySecrets, useSecretStore } from '@uuli/platform';

/**
 * Points this process at the folder `work`: its data folder (`<work>/uuli`) and the home its
 * readers read (`<work>/home`), no watcher, and a keychain held in this process. Call it before any
 * import that reaches memory or the home readers: they read these when they load, and without them
 * the run would use this Mac's own data folder and home.
 */
export function childHome(work: string): void {
  process.env.UULI_HOME = join(work, 'uuli');
  process.env.UULI_SCAN_HOME = join(work, 'home');
  process.env.UULI_NO_WATCH = '1';
  mkdirSync(process.env.UULI_HOME, { recursive: true });
  // Every keychain read and write stays in this process: an MCP case reads the server's token, and
  // a script's run must never reach the system's keychain. A script runs outside `node --test`, so
  // the sandbox's own store is not set for it unless `UULI_SANDBOX` is.
  useSecretStore(memorySecrets());
}
