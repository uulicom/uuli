import { closeSync, openSync } from 'node:fs';
import { join } from 'node:path';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { isSandboxed } from '@uuli/platform';
import { isLiveScratchCopy, NO_HOME, readHome } from './homes.ts';

/**
 * Full Disk Access: whether this process may read Screen Time's database. In the Mac app the
 * process is Uuli; in development it is whatever started the dev server (a terminal). A scratch
 * copy reads plain files in its invented home, which nothing guards, so it never needs it.
 */
export function fullDiskGranted(): boolean {
  if (isLiveScratchCopy() && readHome()) return true;
  try {
    const fd = openSync(
      join(readHome() ?? NO_HOME, 'Library/Application Support/Knowledge/knowledgeC.db'),
      'r'
    );
    closeSync(fd);
    return true;
  } catch {
    return false;
  }
}

/**
 * The choice with Full Disk Access as macOS has it now. It is a permission the user grants in
 * System Settings, not a choice Uuli keeps, so a grant counts without a restart or another pass
 * through the access screen. A test keeps what it says.
 */
export function withDiskNow(choice: AccessChoice): AccessChoice {
  if (isSandboxed() || !choice.deep) return choice;
  const granted = fullDiskGranted();
  return granted === choice.deep.fullDisk
    ? choice
    : { ...choice, deep: { ...choice.deep, fullDisk: granted } };
}

/**
 * Full Disk Access as macOS has it now, written into the saved access choice when it changed, so
 * everything that reads the choice agrees. One field, in one statement: nothing else is saved over.
 */
export async function keepDiskInStep(): Promise<boolean> {
  const granted = fullDiskGranted();
  if (isSandboxed()) return granted;
  const mem = await memory();
  const saved = await mem.getSetting<AccessChoice>('access');
  if (saved?.deep && saved.deep.fullDisk !== granted)
    await mem.mergeSetting('access', {}, { field: 'deep', set: { fullDisk: granted } });
  return granted;
}
