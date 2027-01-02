// The implementation never starts the user's Git binary or loads a shell. Keep
// its object readers out of the startup path on every OS.
import { lstatSync } from 'node:fs';
import { WorktreeIssue } from './worktree-issue.ts';
import { os } from '../os.ts';
import { available } from '../capabilities.ts';

export type WindowsTree = { source: string; folder: string; common: string; branch: string };
export type GitMode = 'worker' | 'inspect' | 'snapshot' | 'create' | 'remove' | 'unregister';

/** What a person reviewed. A merge or cleanup refuses anything newer. */
export type CheckoutReview = {
  head: string;
  /** Every status row. A cleanup's rows include ignored entries. */
  rows: string[];
  /**
   * For a cleanup, the `windowsTreeIdentity` of what each row named. An ignored
   * folder is one row, so this covers everything inside it. Null for nothing.
   */
  identities?: Record<string, string | null>;
  /** For a merge, its other parent, every index stage and the contents to save. */
  merge?: { incoming: string; index: string; files: Record<string, string | null> };
};
export type Expected = {
  review?: CheckoutReview;
  /** Branches that must still point at the commits the person approved. */
  refs?: Record<string, string>;
  /** The mode of each chosen version. NTFS has no executable bit to read back. */
  modes?: Record<string, string>;
};

/** Changes with every save or replacement, but not when a parent folder moves. */
export function fileIdentity(path: string) {
  const s = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  return s ? `${s.dev}:${s.ino}:${s.mtimeNs}:${s.ctimeNs}` : null;
}

/** Like `fileIdentity`, and a folder's answer also covers everything inside it. */
export async function windowsTreeIdentity(path: string) {
  const { treeIdentity } = await import('./git-windows-clean.ts');
  return treeIdentity(path);
}

export function windowsWorktreeAvailable() {
  return os === 'win32' && available('git-worktrees');
}

export async function windowsWorktreeGit(
  tree: WindowsTree,
  cwd: string,
  args: string[],
  mode: GitMode,
  scratch?: string,
  prefix?: number,
  signal?: AbortSignal,
  expected?: Expected
): Promise<string | null> {
  if (!windowsWorktreeAvailable()) return null;
  try {
    const { localGit } = await import('./git-windows-local.ts');
    return await localGit(tree, cwd, args, mode, scratch, prefix, signal, expected);
  } catch (error) {
    // Team merges and cleanup explain what stopped them. Reads only refuse.
    if (error instanceof WorktreeIssue && (mode === 'worker' || mode === 'remove')) throw error;
    return null;
  }
}
