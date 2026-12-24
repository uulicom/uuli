import { os } from '@uuli/platform';
import { win32 } from 'node:path';
import { ordinaryWindowsName, ordinaryWindowsPath } from './scope.ts';

// Git for Windows writes forward slashes in both halves of a worktree link.
// Accept the native spelling too, without resolving aliases or following links.
export function gitLinkPath(value: string, windows = os === 'win32') {
  if (!value || /[\0\r\n\ufffd]/.test(value)) return null;
  if (!windows) return value.startsWith('/') ? value : null;
  if (!ordinaryWindowsPath(value)) return null;
  const path = value.replaceAll('/', '\\');
  return win32.normalize(path) === path ? path : null;
}

// Git emits repository-relative POSIX names, including on Windows. A backslash
// in a Git name must never turn into an extra path component on Windows.
export function gitFileName(file: string, windows = os === 'win32') {
  if (!file || /[\0\r\n\ufffd]/.test(file)) return false;
  return file
    .split('/')
    .every(
      (part) =>
        !!part &&
        part !== '.' &&
        part !== '..' &&
        (!windows || (ordinaryWindowsName(part) && !/^(?:\.git|git~\d+)$/i.test(part)))
    );
}
