// The implementation never starts the user's Git binary or loads a shell. Keep
// its object readers out of the startup path on every OS.
import { os } from '../os.ts';
import { available } from '../capabilities.ts';

export type WindowsTree = { source: string; folder: string; common: string; branch: string };
export type GitMode = 'worker' | 'inspect' | 'snapshot' | 'create' | 'remove' | 'unregister';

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
  signal?: AbortSignal
): Promise<string | null> {
  if (!windowsWorktreeAvailable()) return null;
  try {
    const { localGit } = await import('./git-windows-local.ts');
    return await localGit(tree, cwd, args, mode, scratch, prefix, signal);
  } catch {
    return null;
  }
}
