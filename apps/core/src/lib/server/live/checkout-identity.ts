import { realpathSync, statSync } from 'node:fs';

// Older sessions used the device and inode. Upgrade only while both still match.
export function checkoutIdentity(folder: string, saved?: string) {
  try {
    const info = statSync(folder);
    if (info.isDirectory() && realpathSync(folder) === folder) {
      const stable = info.ino + ':' + info.birthtimeMs;
      if (saved === undefined || saved === stable || saved === info.dev + ':' + info.ino)
        return stable;
    }
  } catch {
    /* The checkout disappeared. */
  }
  return '';
}

export function matchesCheckoutIdentity(folder: string, saved: string) {
  return !!saved && !!checkoutIdentity(folder, saved);
}
