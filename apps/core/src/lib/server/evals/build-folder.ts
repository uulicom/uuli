// Where a persona is built. AI session folders are named for their absolute path, so the path must
// not carry the persona's name. Loads nothing of the app, so it may be imported before UULI_HOME.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** A new empty folder to build one persona in, whose path carries no persona's name. */
export function personaFolder(): string {
  return mkdtempSync(join(tmpdir(), 'uuli-persona-'));
}
