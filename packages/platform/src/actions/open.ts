// Opening things for the user, only ever on their click (hard rule 4): a file
// or link in the app the system picks, a file selected in its folder, a date
// in the calendar. Showing in a folder and the calendar work on the Mac and
// Windows; their capability rows say so, and a row that gains a system needs
// its branch here in the same change.
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import { isSandboxed } from '../sandbox.ts';
import { dirname, isAbsolute, join, resolve, win32 } from 'node:path';
import { run, type RunOptions } from '../exec.ts';
import { os } from '../os.ts';
import { fileAction, shellPath } from './open-windows.ts';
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
    if (shellPath(target)) return fileAction(target, 'open');
    return explorer([args], { timeoutMs, windowsVerbatimArguments: true });
  }
  if (target.startsWith('-') || target.includes('\0')) return false;
  return (await runAction('/usr/bin/xdg-open', [target], { timeoutMs })).ok;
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

/** Opens the file's folder with the file selected. */
export async function showInFolder(path: string): Promise<boolean | Unavailable> {
  const off = unavailable('show-in-folder');
  if (off) return off;
  if (os === 'win32') {
    return fileAction(path, 'select');
  }
  if (os === 'linux') {
    if (!isAbsolute(path) || path.includes('\0')) return false;
    const uri = pathToFileURL(path).href;
    const shown = await runAction(
      '/usr/bin/gdbus',
      [
        'call',
        '--session',
        '--dest',
        'org.freedesktop.FileManager1',
        '--object-path',
        '/org/freedesktop/FileManager1',
        '--method',
        'org.freedesktop.FileManager1.ShowItems',
        JSON.stringify([uri]),
        "''"
      ],
      { timeoutMs: 5000 }
    );
    // A file that may be unsafe to run must only ever be revealed.
    return shown.ok || openItem(dirname(path));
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
  if (os !== 'darwin') return openItem(icsFile, { timeoutMs: 10_000 });
  return (await run('/usr/bin/open', ['-a', 'Calendar', icsFile], { timeoutMs: 10_000 })).ok;
}

export interface InstalledApp {
  name: string;
  bundle: string;
  path: string;
  version: string;
  accepts: boolean;
}

// Native Launch Services and the Applications folders are authoritative. Spotlight supplies
// extra candidates only. No app inventory or install paths are sent to the model.
export async function installedApps(target?: string): Promise<InstalledApp[]> {
  if (unavailable('open-app') || isSandboxed() || process.env.UULI_SCAN_HOME) return [];
  const { UULI_RESOURCES: root, VITE_UULI_DESKTOP_DEV: dev } = process.env;
  const staged = root && !dev;
  const program = staged ? join(root, 'server', 'bin', 'uuli-apps') : '/usr/bin/swift';
  const args = staged ? [] : [resolve(process.cwd(), '../desktop/helpers/apps.swift')];
  if (target) args.push(target);
  const candidates = await run(
    '/usr/bin/mdfind',
    ['-0', 'kMDItemContentType == "com.apple.application-bundle"'],
    { timeoutMs: 4000 }
  );
  const found = await run(program, args, {
    input: JSON.stringify(candidates.ok ? candidates.stdout.split('\0') : []),
    timeoutMs: 20000,
    maxBuffer: 4 * 1024 * 1024
  });
  if (!found.ok) throw new Error('App discovery unavailable');
  const apps: InstalledApp[] = JSON.parse(found.stdout);
  return apps.filter(
    (a) =>
      a.path.startsWith('/') &&
      a.path.endsWith('.app') &&
      a.name &&
      a.bundle &&
      a.version &&
      !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(a.name + a.bundle + a.path)
  );
}

export function launchArgs(app: InstalledApp, path?: string): string[] | null {
  if (!app.path.startsWith('/') || !app.path.endsWith('.app')) return null;
  if (path === undefined) return [app.path];
  if (!app.accepts || !path.startsWith('/') || /[\x00-\x1f]/.test(path)) return null;
  return app.path === '/System/Library/CoreServices/Finder.app'
    ? ['-R', path]
    : ['-a', app.path, path];
}

export async function launchOnMac(app: InstalledApp, path?: string): Promise<boolean> {
  if (unavailable('open-app') || isSandboxed() || process.env.UULI_SCAN_HOME) return false;
  const args = launchArgs(app, path);
  if (!args) return false;
  try {
    if (realpathSync(app.path) !== app.path) return false;
    return (await runAction('/usr/bin/open', args, { timeoutMs: 5000 })).ok;
  } catch {
    return false;
  }
}

// Ask the system for its HTTPS handler, not the editor assigned to .html.
// Resolve the file on the server and never put a path into script source.
export async function openBrowserFile(path: string, unchanged: () => boolean) {
  if (
    !isAbsolute(path) ||
    path.includes('\0') ||
    !/[.](html?|pdf|png|gif|jpe?g|webp|wav|mp4|webm|mov|m4v|txt)$/i.test(path) ||
    unavailable('open-item')
  )
    return false;
  if (os === 'win32') return fileAction(path, 'browser', unchanged);
  if (os === 'linux') {
    if (!unchanged()) return false;
    const script = `
from gi.repository import Gio
import sys
app = Gio.AppInfo.get_default_for_uri_scheme("https")
if not app or not app.launch_uris([sys.argv[1]], None):
    sys.exit(1)
`;
    return (
      await runAction(
        '/usr/bin/python3',
        ['-I', '-c', script, pathToFileURL(path, { windows: false }).href],
        {
          timeoutMs: 5000
        }
      )
    ).ok;
  }
  const lookup = await runAction(
    '/usr/bin/osascript',
    [
      '-l',
      'JavaScript',
      '-e',
      "ObjC.import('AppKit'); ObjC.unwrap($.NSBundle.bundleWithURL($.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL($.NSURL.URLWithString('https://example.invalid/'))).bundleIdentifier)"
    ],
    { timeoutMs: 4000 }
  );
  const bundle = lookup.stdout.trim();
  if (!lookup.ok || !bundle.includes('.') || !unchanged()) return false;
  return (await openApp(bundle, pathToFileURL(path).href)) === true;
}
