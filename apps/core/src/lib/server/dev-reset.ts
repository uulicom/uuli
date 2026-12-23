// The Mac supervisor passes the previous exit code to the next core. A crash alone
// or a file left by a previous launch must never authorize a reset.
import { lstatSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const DEV_RESET_EXIT = 86;
const marker = '.reset-dev-on-restart';

export function requestDevReset(home: string) {
  writeFileSync(join(home, marker), String(process.ppid), { flag: 'wx', mode: 0o600 });
}

// Only the validated desktop Dev launcher calls this, before Vite imports the
// database or starts collection. Never follow links into a project or another profile.
export function applyDevReset(home: string, previousExit: string | undefined) {
  const file = join(home, marker);
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info) return false;
  if (!info.isFile() || info.nlink !== 1 || info.size > 20)
    throw new Error('Invalid Dev reset request.');
  if (
    previousExit !== String(DEV_RESET_EXIT) ||
    readFileSync(file, 'utf8') !== String(process.ppid)
  ) {
    unlinkSync(file);
    return false;
  }
  // Only profile state. Leave the runtime socket and lock, downloaded models,
  // exported drafts and files outside the profile alone.
  for (const name of [
    'changes',
    'chat-media',
    'connections',
    'debug',
    'faces',
    'ics',
    'organize',
    'pill.json',
    'scans',
    'voice',
    'postgres',
    'db'
  ]) {
    rmSync(join(home, name), { recursive: true, force: true });
  }
  unlinkSync(file);
  return true;
}
