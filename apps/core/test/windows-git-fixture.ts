// Run the Windows Git adapter on any computer, with its real files and refs.
// Only the choice of adapter is simulated. NTFS behavior needs Windows itself.
import { mock } from 'node:test';
import * as platform from '@uuli/platform';
import { localGit } from '../../../packages/platform/src/actions/git-windows-local.ts';

export const windows: { before?: (words: string[]) => void | Promise<void> } = {};
export function useWindowsGit() {
  mock.module('@uuli/platform', {
    exports: {
      ...platform,
      checkoutName: (slug: string) => platform.checkoutName(slug, 'win32'),
      checkoutSlug: (name: string) => platform.checkoutSlug(name, 'win32'),
      registrationName: (name: string) => platform.registrationName(name, 'win32'),
      windowsWorktreeAvailable: () => true,
      windowsWorktreeGit: async (...args: Parameters<typeof platform.windowsWorktreeGit>) => {
        try {
          await windows.before?.(args[2]);
          return await localGit(...args);
        } catch (error) {
          if (error instanceof platform.WorktreeIssue && ['worker', 'remove'].includes(args[3]))
            throw error;
          return null;
        }
      }
    }
  });
}
