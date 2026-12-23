// Where Uuli keeps its data and its logs on each system, and where the user's
// everyday folders (Desktop, Documents and the rest) really are. The Mac shell
// (apps/desktop) uses the same data and log folders, so the two must change together.
import { lstat, mkdtemp, readFile, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { posix, win32 } from 'node:path';
import { isSandboxed } from './sandbox.ts';
import { run } from './exec.ts';
import { os, type Os } from './os.ts';

/** The system, its environment and the home folder; tests pass their own. */
export interface Where {
  os?: Os;
  env?: NodeJS.ProcessEnv;
  home?: string;
}

function resolveWhere(w: Where) {
  const o = w.os ?? os;
  // Windows paths are joined the Windows way whatever system the test runs on.
  return {
    o,
    env: w.env ?? process.env,
    home: w.home ?? homedir(),
    path: o === 'win32' ? win32 : posix
  };
}

/**
 * The folder for an app's data, named `name`: `~/Library/Application Support/<name>` on macOS,
 * `%APPDATA%\<name>` on Windows, `${XDG_DATA_HOME:-~/.local/share}/<name>` on Linux.
 */
export function dataDir(name: string, w: Where = {}): string {
  const { o, env, home, path } = resolveWhere(w);
  if (o === 'darwin') return path.join(home, 'Library', 'Application Support', name);
  if (o === 'win32') return path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), name);
  return path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), name);
}

/**
 * Uuli's log folder: `~/Library/Logs/Uuli` on macOS, `%LOCALAPPDATA%\Uuli\Logs` on Windows,
 * `${XDG_STATE_HOME:-~/.local/state}/Uuli` on Linux.
 */
export function logsDir(w: Where = {}): string {
  const { o, env, home, path } = resolveWhere(w);
  if (o === 'darwin') return path.join(home, 'Library', 'Logs', 'Uuli');
  if (o === 'win32')
    return path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Uuli', 'Logs');
  return path.join(env.XDG_STATE_HOME || path.join(home, '.local', 'state'), 'Uuli');
}

/**
 * Windows can redirect everyday folders to a file share, including the host
 * of a VM. Do not even probe a share for existence before the person picks it.
 * A link inside the profile can lead to the same place. Stop at the first link.
 */
export async function redirectedFolder(folder: string, home = homedir(), system: Os = os) {
  if (system !== 'win32') return false;
  if (!/^[a-z]:[\\/]/i.test(folder) || !/^[a-z]:[\\/]/i.test(home)) return true;
  const tail = win32.relative(home, folder);
  if (!tail || win32.isAbsolute(tail) || tail === '..' || tail.startsWith('..\\')) return true;
  let path = home;
  for (const name of tail.split(win32.sep)) {
    path = win32.join(path, name);
    try {
      if ((await lstat(path)).isSymbolicLink()) return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== 'ENOENT';
    }
  }
  return false;
}

/** The everyday folders, by what they hold. */
export type UserFolderKind =
  'desktop' | 'documents' | 'downloads' | 'pictures' | 'music' | 'videos' | 'screenshots';

/** The folders directly under the home folder by default; screenshots go inside Pictures. */
type HomeFolderKind = Exclude<UserFolderKind, 'screenshots'>;

/** Each everyday folder's value in the Windows registry key below. */
const REGISTRY: Record<UserFolderKind, string> = {
  desktop: 'Desktop',
  documents: 'Personal',
  downloads: '{374DE290-123F-4565-9164-39C4925E467B}',
  pictures: 'My Pictures',
  music: 'My Music',
  videos: 'My Video',
  // Where Windows key + Print Screen and the Snipping Tool save; OneDrive often moves it.
  screenshots: '{B7BEDE81-DF94-4682-A7D8-57A52620B86F}'
};

// The keys of a Record<UserFolderKind, ...> are exactly the kinds.
const KINDS = Object.keys(REGISTRY) as UserFolderKind[];

/**
 * Each folder under the home folder: its name on the Mac and elsewhere (only videos differs: the
 * Mac's Movies) and its name in Linux's `user-dirs.dirs`.
 */
const HOME_FOLDERS: Record<HomeFolderKind, { mac: string; elsewhere: string; xdg: string }> = {
  desktop: { mac: 'Desktop', elsewhere: 'Desktop', xdg: 'DESKTOP' },
  documents: { mac: 'Documents', elsewhere: 'Documents', xdg: 'DOCUMENTS' },
  downloads: { mac: 'Downloads', elsewhere: 'Downloads', xdg: 'DOWNLOAD' },
  pictures: { mac: 'Pictures', elsewhere: 'Pictures', xdg: 'PICTURES' },
  music: { mac: 'Music', elsewhere: 'Music', xdg: 'MUSIC' },
  videos: { mac: 'Movies', elsewhere: 'Videos', xdg: 'VIDEOS' }
};

const HOME_KINDS = Object.keys(HOME_FOLDERS) as HomeFolderKind[];

const SHELL_FOLDERS_KEY =
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders';

/** True when `home` is this user's own home folder, not a synthetic one (UULI_SCAN_HOME). */
function isOwnHome(home: string, o: Os): boolean {
  // Windows paths ignore case, so C:\Users\Ada and c:\users\ada are one folder.
  if (o === 'win32')
    return win32.resolve(home).toLowerCase() === win32.resolve(homedir()).toLowerCase();
  return posix.resolve(home) === posix.resolve(homedir());
}

/**
 * Where an everyday folder really is. On the Mac always `~/Desktop`, `~/Documents` and so on
 * (`~/Movies` for videos). On Windows the user's known folders from the registry, since OneDrive
 * or a policy may have moved them; on Linux `XDG_*_DIR` from `user-dirs.dirs`. Either falls back
 * to the folder's usual name under the home folder. A home that is not this user's own (a
 * synthetic person's, through UULI_SCAN_HOME) is not in the registry, so on Windows its folders
 * are always under it; on Linux its own `.config/user-dirs.dirs` is read.
 *
 * Screenshots: Windows' Screenshots known folder; without one, and on the Mac and Linux, the
 * `Screenshots` folder inside Pictures (where GNOME saves them). The Mac saves screenshots to the
 * Desktop by default, and its reader finds them through Spotlight rather than asking here.
 */
export async function userFolder(kind: UserFolderKind, w: Where = {}): Promise<string> {
  const { o, env, home, path } = resolveWhere(w);
  // On Windows, changing USERPROFILE also changes homedir() but leaves HKCU
  // pointed at the signed-in user. Never import their redirected folders in a fixture.
  const own =
    isOwnHome(home, o) && !(o === 'win32' && (isSandboxed() || process.env.UULI_SCAN_HOME));
  if (kind === 'screenshots') {
    const known = o === 'win32' && own && shellFolderPaths(await shellFoldersExport(), env)[kind];
    return known || path.join(await userFolder('pictures', w), 'Screenshots');
  }
  const folder = HOME_FOLDERS[kind];
  if (o === 'darwin') return path.join(home, folder.mac);
  const fallback = path.join(home, folder.elsewhere);
  if (o === 'win32')
    return (own && shellFolderPaths(await shellFoldersExport(), env)[kind]) || fallback;
  const config = (own && env.XDG_CONFIG_HOME) || path.join(home, '.config');
  // No user-dirs.dirs is usual on a minimal system: every folder is then in its usual place.
  const text = await readFile(path.join(config, 'user-dirs.dirs'), 'utf8').catch(() => '');
  return userDirsPaths(text, home)[kind] ?? fallback;
}

/**
 * The registry key's export, empty when it cannot be read. A good read is kept for the life of
 * the process; an empty one is not, so a later call tries again (an unusable temp folder, say,
 * may be fixed by then) and until then every folder is in its usual place.
 */
let exported: Promise<string> | undefined;
function shellFoldersExport(): Promise<string> {
  exported ??= readShellFolders().then((text) => {
    if (!text) exported = undefined;
    return text;
  });
  return exported;
}

async function readShellFolders(): Promise<string> {
  if (os !== 'win32') return '';
  // `reg query` prints in the console's code page, which turns a folder name such as Työpöytä
  // into other letters or question marks; `reg export` writes UTF-16 to a file, so the key is
  // exported and read back.
  let dir: string | undefined;
  try {
    dir = await mkdtemp(win32.join(tmpdir(), 'uuli-folders-'));
    const file = win32.join(dir, 'folders.reg');
    // By full path, so a reg.exe in the working folder is never the one started.
    const reg = win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe');
    const r = await run(reg, ['export', SHELL_FOLDERS_KEY, file, '/y'], { timeoutMs: 5_000 });
    // Without the key every folder falls back to its usual place under the home folder.
    return r.ok ? await readFile(file, 'utf16le') : '';
  } catch {
    // No temp folder to export into, or the export said it worked but left no file: the same
    // fallback.
    return '';
  } finally {
    // A temp folder that cannot be deleted is left behind rather than failing the lookup.
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** A `.reg` file's quoted text, with its `\\` and `\"` escapes undone. */
const unescapeQuoted = (s: string) => s.replace(/\\(.)/g, '$1');

/**
 * The everyday folders in an export of the User Shell Folders key, with `%USERPROFILE%`-style
 * variables expanded from `env`. A value that names an unknown variable or is not an absolute
 * path is left out, so its folder falls back to the usual place.
 */
export function shellFolderPaths(
  regExport: string,
  env: NodeJS.ProcessEnv
): Partial<Record<UserFolderKind, string>> {
  const values = new Map<string, string>();
  // A long hex value goes on over several lines, each ending in a backslash.
  for (const line of regExport.replace(/\\\r?\n\s*/g, '').split(/\r?\n/)) {
    const m = /^"((?:[^"\\]|\\.)*)"=(?:"((?:[^"\\]|\\.)*)"|hex\(2\):([0-9a-fA-F,]*))\s*$/.exec(
      line
    );
    if (!m) continue;
    // REG_EXPAND_SZ is written as hex(2): its UTF-16 bytes, ending in a zero character.
    const value =
      m[2] !== undefined
        ? unescapeQuoted(m[2])
        : Buffer.from(
            (m[3] ?? '')
              .split(',')
              .filter(Boolean)
              .map((h) => parseInt(h, 16))
          )
            .toString('utf16le')
            .replace(/\0+$/, '');
    values.set(unescapeQuoted(m[1] ?? ''), value);
  }
  // Windows variable names ignore case: %UserProfile% is %USERPROFILE%.
  const lookup = (name: string) =>
    Object.entries(env).find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1];
  const out: Partial<Record<UserFolderKind, string>> = {};
  for (const kind of KINDS) {
    const raw = values.get(REGISTRY[kind]);
    if (!raw) continue;
    const names = [...raw.matchAll(/%([^%]+)%/g)].map((v) => v[1] ?? '');
    if (names.some((n) => lookup(n) === undefined)) continue;
    const path = raw.replace(/%([^%]+)%/g, (_, n: string) => lookup(n) ?? '');
    if (win32.isAbsolute(path)) out[kind] = path;
  }
  return out;
}

/**
 * The everyday folders in a Linux `user-dirs.dirs` (lines like `XDG_DESKTOP_DIR="$HOME/Desktop"`).
 * A folder set to the home folder itself means "none" by the XDG convention, so it is left out.
 */
export function userDirsPaths(text: string, home: string): Partial<Record<UserFolderKind, string>> {
  const out: Partial<Record<UserFolderKind, string>> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*XDG_([A-Z]+)_DIR="((?:[^"\\]|\\.)*)"\s*$/.exec(line);
    const kind = m && HOME_KINDS.find((k) => HOME_FOLDERS[k].xdg === m[1]);
    if (!kind) continue;
    const value = unescapeQuoted(m[2] ?? '');
    const path = /^\$HOME(\/|$)/.test(value) ? posix.join(home, value.slice(5)) : value;
    if (posix.isAbsolute(path) && posix.resolve(path) !== posix.resolve(home)) out[kind] = path;
  }
  return out;
}
