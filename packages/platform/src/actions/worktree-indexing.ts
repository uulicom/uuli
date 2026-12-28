import { writeFile } from 'node:fs/promises';
import { join, win32 } from 'node:path';
import { os, type Os } from '../os.ts';
import { bindings } from './win32.ts';

// Decorate only new working directories. Branches, saved paths and the shared
// parent stay stable, including when two versions of Uuli share a machine.
export function checkoutName(slug: string, platform: Os = os) {
  if (platform === 'darwin') return slug + '.noindex';
  if (platform === 'linux') return '.' + slug;
  return slug;
}

export function checkoutSlug(name: string, platform: Os = os) {
  const slug =
    platform === 'darwin'
      ? name.replace(/\.noindex$/, '')
      : platform === 'linux'
        ? name.replace(/^\./, '')
        : name;
  return /^[a-zA-Z0-9_-]{1,48}-[0-9a-f]{12}$/.test(slug) ? slug : undefined;
}

// Git substitutes a dash for a leading dot in its administrative directory.
export function registrationName(name: string, platform: Os = os) {
  return platform === 'linux' && name.startsWith('.') && checkoutSlug(name, platform)
    ? '-' + name.slice(1)
    : name;
}

// GNOME also honors this marker for existing children. Never write inside a
// checkout, follow a marker link or replace a file the user already has.
export async function markWorktreeRoot(root: string) {
  if (os !== 'linux') return;
  await writeFile(join(root, '.nomedia'), '', { flag: 'wx', mode: 0o600 }).catch(() => {});
}

const attributes = bindings((k) => {
  const dll = k.load('kernel32.dll');
  return {
    get: dll.func('uint32_t __stdcall GetFileAttributesW(str16 name)') as (path: string) => number,
    set: dll.func('int __stdcall SetFileAttributesW(str16 name, uint32_t flags)') as (
      path: string,
      flags: number
    ) => number
  };
});

// Apply before materializing any files so NTFS passes the bit to descendants.
// A volume without attribute support can still hold a usable checkout.
export async function markNewWindowsCheckout(folder: string) {
  if (os !== 'win32') return;
  try {
    const api = await attributes();
    const path = win32.toNamespacedPath(folder);
    const flags = api.get(path);
    const notContentIndexed = 0x2000;
    if (flags !== 0xffffffff && flags & 0x10 && !(flags & (0x400 | notContentIndexed)))
      api.set(path, flags | notContentIndexed);
  } catch {
    // This optimization is independent of Git permissions and checkout safety.
  }
}
