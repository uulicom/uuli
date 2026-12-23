// What Organize knows about a file: name, size and dates, from `lstat`. It never opens a file,
// follows a symlink, or walks into a code project or an app bundle.
import { existsSync, lstatSync, readdirSync, type Stats } from 'node:fs';
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  posix,
  relative,
  sep,
  win32
} from 'node:path';
import {
  cloudOnly,
  os,
  userFolder,
  type CloudAnswer,
  type Os,
  type UserFolderKind,
  type Where
} from '@uuli/platform';
import { NO_HOME, readHome } from '../homes.ts';

/** The everyday folders Organize may look in and change, by what each holds. Nothing else. */
export type Everyday = Extract<
  UserFolderKind,
  'downloads' | 'desktop' | 'documents' | 'pictures' | 'videos'
>;

/** Each everyday folder's name on the Mac, where Organize knows them by name. */
const MAC_NAMES = {
  downloads: 'Downloads',
  desktop: 'Desktop',
  documents: 'Documents',
  pictures: 'Pictures',
  videos: 'Movies'
} as const satisfies Record<Everyday, string>;

const EVERYDAY_KINDS = Object.keys(MAC_NAMES) as Everyday[];

/**
 * Which everyday folder each picked folder is, in order; others are left out. On the Mac by name
 * (a Downloads anywhere counts); elsewhere by where the system keeps it (`userFolder`), since
 * OneDrive moves folders and names vary by language.
 */
export async function everydayRoots(
  folders: string[],
  where: Where = {}
): Promise<Map<string, Everyday>> {
  const o = where.os ?? os;
  const roots = new Map<string, Everyday>();
  if (o === 'darwin') {
    for (const f of folders) {
      const kind = EVERYDAY_KINDS.find((k) => MAC_NAMES[k] === basename(f));
      if (kind) roots.set(f, kind);
    }
    return roots;
  }
  // Windows paths ignore case: C:\Users\Ada\Videos and c:\users\ada\videos are one folder.
  const same = (p: string) => (o === 'win32' ? win32.resolve(p).toLowerCase() : posix.resolve(p));
  const known = new Map(
    await Promise.all(
      EVERYDAY_KINDS.map(async (k) => [same(await userFolder(k, where)), k] as const)
    )
  );
  for (const f of folders) {
    const kind = known.get(same(f));
    if (kind) roots.set(f, kind);
  }
  return roots;
}

export interface FileEntry {
  path: string;
  name: string;
  /** Lowercase extension without the dot: "pdf". */
  ext: string;
  /** The picked everyday folder it was found under. */
  root: string;
  /** Which everyday folder `root` is. */
  rootKind: Everyday;
  /** True for a file directly in its everyday folder, not in a subfolder. */
  loose: boolean;
  bytes: number;
  mtime: number;
  atime: number;
  birthtime: number;
  /** When it arrived or last changed, whichever is newer: its age for the 30-day rule. */
  touched: number;
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'Library', '.Trash']);
/** Folders that are really one document or an app: never walked into. */
const PACKAGE_DIR =
  /\.(app|photoslibrary|bundle|pkg|mpkg|framework|plugin|rtfd|key|pages|numbers|fcpbundle|imovielibrary|logicx|band|xcodeproj|xcworkspace|lrlibrary|lrdata|musiclibrary|tvlibrary|sparsebundle|dmg|scriptd)$/i;
/** A folder holding one of these is a code project: Organize leaves it whole. */
const PROJECT_MARKERS = ['.git', 'package.json', 'Cargo.toml', 'go.mod', 'pyproject.toml'];

/** Finds which of these files keep their contents only in the cloud. */
export type CloudCheck = (files: { path: string; st: Stats }[]) => Promise<CloudAnswer>;

/**
 * The files whose contents live only in the cloud: moving one would download it. On the Mac, a
 * size with no blocks on disk. On Windows, OneDrive's attributes (`cloudOnly`), never blocks:
 * NTFS reports 0 blocks for a small file. `windows` stands in for Windows' check in tests.
 */
export async function cloudOnlyFiles(
  files: { path: string; st: Stats }[],
  o: Os = os,
  windows: typeof cloudOnly = cloudOnly
): Promise<CloudAnswer> {
  if (o === 'win32') return windows(files.map((f) => f.path));
  return new Set(files.filter((f) => f.st.size > 0 && f.st.blocks === 0).map((f) => f.path));
}

export interface ScanResult {
  files: FileEntry[];
  cloud: number;
  /** Files left out because the check for cloud-only files could not run. */
  unchecked: number;
}

/** How many levels below an everyday folder are read: one more in Documents, none elsewhere. */
export const levelsBelow = (kind: Everyday) => (kind === 'documents' ? 1 : 0);

/**
 * Every file in the everyday folders, by name, size and dates, to `levelsBelow`. Hidden files,
 * symlinks and cloud-only files are left out; the cloud ones are counted.
 */
export async function scanFolders(
  roots: ReadonlyMap<string, Everyday>,
  findCloudOnly: CloudCheck = cloudOnlyFiles
): Promise<ScanResult> {
  const found: { entry: FileEntry; st: Stats }[] = [];
  let cloud = 0;
  const walk = (root: { path: string; kind: Everyday }, dir: string, depth: number) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (name.startsWith('.')) {
        // An old-style iCloud placeholder: ".Report.pdf.icloud".
        if (name.endsWith('.icloud')) cloud++;
        continue;
      }
      if (SKIP_DIRS.has(name)) continue;
      const path = join(dir, name);
      let st: Stats;
      try {
        st = lstatSync(path);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        if (depth <= 0 || PACKAGE_DIR.test(name)) continue;
        if (PROJECT_MARKERS.some((m) => existsSync(join(path, m)))) continue;
        walk(root, path, depth - 1);
        continue;
      }
      if (!st.isFile()) continue;
      const birth = st.birthtimeMs || st.mtimeMs;
      found.push({
        st,
        entry: {
          path,
          name,
          ext: extname(name).slice(1).toLowerCase(),
          root: root.path,
          rootKind: root.kind,
          loose: dirname(path) === root.path,
          bytes: st.size,
          mtime: st.mtimeMs,
          atime: st.atimeMs,
          birthtime: birth,
          touched: Math.max(st.mtimeMs, birth)
        }
      });
    }
  };
  for (const [path, kind] of roots) walk({ path, kind }, path, levelsBelow(kind));
  const online = await findCloudOnly(found.map(({ entry, st }) => ({ path: entry.path, st })));
  const files = found.filter((f) => !online.has(f.entry.path)).map((f) => f.entry);
  // When the check could not run, every file is left out all the same, but it is not "cloud".
  return online.failed
    ? { files, cloud, unchecked: online.size }
    : { files, cloud: cloud + online.size, unchecked: 0 };
}

/** The apps on this Mac, by name without ".app". */
export function installedApps(
  dirs = os === 'darwin'
    ? ['/Applications', '/Applications/Utilities', join(readHome() ?? NO_HOME, 'Applications')]
    : []
): string[] {
  const out = new Set<string>();
  for (const d of dirs) {
    try {
      for (const n of readdirSync(d)) if (n.endsWith('.app')) out.add(n.slice(0, -4));
    } catch {
      // A folder that is not there has no apps.
    }
  }
  return [...out];
}

/** A path for the page: relative to home when under it, with `/` on every system. */
export function homeRelative(path: string, home = readHome() ?? NO_HOME): string {
  const r = relative(home, path);
  // On Windows a path on another drive comes back absolute, not as '..'.
  return r.startsWith('..') || isAbsolute(r) ? path : r.split(sep).join('/');
}
