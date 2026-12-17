// Opening things for the user, only ever on their click (hard rule 4): a file
// or link in the app the system picks, a file selected in its folder, a date
// in the calendar. Showing in a folder and the calendar work on the Mac and
// Windows; their capability rows say so, and a row that gains a system needs
// its branch here in the same change.
import { realpathSync } from 'node:fs';
import { isSandboxed } from '../sandbox.ts';
import { win32 } from 'node:path';
import { run, type RunOptions } from '../exec.ts';
import { os } from '../os.ts';
import { runAction } from './run.ts';
import { unavailable, type Unavailable } from './unavailable.ts';

/**
 * Opens a file or a link in the app the system picks. True when the system took it. `timeoutMs`
 * is how long the opener may take; setup's System Settings panes allow 8 seconds, as before.
 */
export async function openItem(
  target: string,
  { timeoutMs = 5_000 }: { timeoutMs?: number } = {}
): Promise<boolean | Unavailable> {
  const off = unavailable('open-item');
  if (off) return off;
  if (os === 'darwin') return (await runAction('/usr/bin/open', [target], { timeoutMs })).ok;
  if (os === 'win32') {
    const args = openArgs(target);
    if (!args) return false;
    return explorer([args], { timeoutMs, windowsVerbatimArguments: true });
  }
  return (await runAction('xdg-open', [target], { timeoutMs })).ok;
}

/**
 * Brings an app forward by its bundle id, only ever on the user's click: the app a list item's
 * message came from (docs/decisions/2026-12-11_an-item-opens-where-it-came-from-on-your-click.md).
 * The id is letters, digits, dots and hyphens, so it can never be read as a switch. With `link`
 * (a `scheme://` address with no space), that app opens the link, never the app the system would
 * pick for it. Mac only.
 */
export async function openApp(bundle: string, link?: string): Promise<boolean | Unavailable> {
  const off = unavailable('open-app');
  if (off) return off;
  const args = openAppArgs(bundle, link);
  return args ? (await runAction('/usr/bin/open', args, { timeoutMs: 5_000 })).ok : false;
}

/** `open`'s arguments for `openApp`, or null for a bundle id or a link it will not pass on. */
export function openAppArgs(bundle: string, link?: string): string[] | null {
  if (!/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(bundle)) return null;
  if (link === undefined) return ['-b', bundle];
  return /^[a-z][a-z0-9+.-]*:\/\/\S+$/.test(link) ? ['-b', bundle, link] : null;
}

/**
 * Explorer's command line that opens `target`, or null for one it would misread. Explorer splits
 * its command line at commas and Node quotes only a target with a space, so the target is always
 * quoted here and passed as written. A quote or a NUL could break out of the quotes; a target
 * that starts with "/" is a switch to Explorer, not something to open.
 */
export function openArgs(target: string): string | null {
  if (target.startsWith('/') || /["\0]/.test(target)) return null;
  return `"${target.replace(TRAILING_BACKSLASHES, '')}"`;
}

/**
 * Backslashes at the end, which would sit against a closing quote and read as escaping it. A
 * drive's root (`C:\`) keeps its own.
 */
const TRAILING_BACKSLASHES = /(?<!^[a-zA-Z]:)\\+$/;

/**
 * Starts Explorer by full path, so an explorer.exe in the working folder is never the one
 * started. Explorer exits with 1 even when it did what was asked; only failing to start fails.
 */
async function explorer(args: string[], opts: RunOptions): Promise<boolean> {
  const file = win32.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe');
  return (await runAction(file, args, opts)).code !== null;
}

/**
 * Explorer's command line that opens `path`'s folder with it selected, or null for anything but
 * a full local or network path. Explorer splits its command line at commas, so the path is
 * always quoted; a Windows path can never hold a quote, so the quotes cannot be broken out of.
 */
export function selectArgs(path: string): string | null {
  const full = win32.normalize(path).replace(TRAILING_BACKSLASHES, '');
  if (!/^(?:[a-zA-Z]:\\|\\\\[^\\])/.test(full) || /["\0]/.test(full)) return null;
  return `/select,"${full}"`;
}

/** Opens the file's folder with the file selected. */
export async function showInFolder(path: string): Promise<boolean | Unavailable> {
  const off = unavailable('show-in-folder');
  if (off) return off;
  if (os === 'win32') {
    const args = selectArgs(path);
    if (!args) return false;
    return explorer([args], { timeoutMs: 5_000, windowsVerbatimArguments: true });
  }
  return (await runAction('/usr/bin/open', ['-R', path], { timeoutMs: 5_000 })).ok;
}

/**
 * Opens an .ics file in Calendar, which asks the user before it saves anything. Through `run`
 * (SIGKILL at the limit), as the calendar route ran it before. On Windows the .ics opens in
 * the app the user picked for calendar files, which asks the same way.
 */
export async function addToCalendar(icsFile: string): Promise<boolean | Unavailable> {
  const off = unavailable('add-to-calendar');
  if (off) return off;
  if (os === 'win32') return openItem(icsFile, { timeoutMs: 10_000 });
  return (await run('/usr/bin/open', ['-a', 'Calendar', icsFile], { timeoutMs: 10_000 })).ok;
}

// Exact installation paths. An AI cannot supply an executable, flags or a URL.
const applications = {
  'Microsoft Edge': '/Applications/Microsoft Edge.app',
  'Google Chrome': '/Applications/Google Chrome.app',
  Safari: '/Applications/Safari.app',
  Firefox: '/Applications/Firefox.app',
  'Visual Studio Code': '/Applications/Visual Studio Code.app',
  Cursor: '/Applications/Cursor.app',
  TextEdit: '/System/Applications/TextEdit.app',
  Preview: '/System/Applications/Preview.app',
  Finder: '/System/Library/CoreServices/Finder.app',
  Notes: '/System/Applications/Notes.app',
  Mail: '/System/Applications/Mail.app',
  Calendar: '/System/Applications/Calendar.app',
  Slack: '/Applications/Slack.app'
} as const;
export type LaunchName = keyof typeof applications;
export const launchNames = Object.keys(applications) as LaunchName[];

export function launchArgs(app: LaunchName, path?: string): string[] | null {
  if (!Object.hasOwn(applications, app)) return null;
  if (path === undefined) return [applications[app]];
  if (!path.startsWith('/') || /[\x00-\x1f]/.test(path)) return null;
  return app === 'Finder' ? ['-R', path] : ['-a', applications[app], path];
}

export async function launchOnMac(app: LaunchName, path?: string): Promise<boolean> {
  if (unavailable('open-app') || isSandboxed() || process.env.UULI_SCAN_HOME) return false;
  const args = launchArgs(app, path);
  if (!args) return false;
  try {
    const resolved = realpathSync(applications[app]);
    // Current macOS installs Safari on the system's signed Cryptex volume.
    if (
      resolved !== applications[app] &&
      !(
        app === 'Safari' &&
        resolved === '/System/Volumes/Preboot/Cryptexes/App/System/Applications/Safari.app'
      )
    )
      return false;
    return (await runAction('/usr/bin/open', args, { timeoutMs: 5000 })).ok;
  } catch {
    return false;
  }
}
