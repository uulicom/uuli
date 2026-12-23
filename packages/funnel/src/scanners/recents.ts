// Recent work, by name only, from each app's own recent list where it lives
// in a plain file the user can read: editors, Bambu Studio, DaVinci Resolve,
// Slack workspaces, and (with Full Disk Access) the system's recent-documents
// lists and Microsoft Office. Never opens an app and never reads a document.
import { lstat, readFile, realpath } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { RawItem } from '@uuli/contract';
import { mapLimit } from '../util/exec.ts';
import { exists, fmt, list } from '../util/fs.ts';
import { isDict, readPlist, type PlistValue } from '../util/plist.ts';
import { queryCopy } from '../util/sqlite.ts';
import { splitExt, tokensFromName } from '../tokens.ts';

/** One app's recent items, names only. */
export interface Recents {
  /** Stable id: 'vscode', 'bambu', or a bundle id for system lists. */
  app: string;
  label: string;
  kind: 'recent-project' | 'recent-doc' | 'workspace';
  names: string[];
}

const SUPPORT = ['Library', 'Application Support'];

/** The last path component of a file URL or path, without its extension for files. */
export function nameFromUri(uri: string, keepExt = false): string | null {
  let path = uri;
  if (/^[a-z][a-z0-9+.-]*:/i.test(uri)) {
    try {
      const u = new URL(uri);
      path = decodeURIComponent(u.pathname);
    } catch {
      return null;
    }
  }
  const base = basename(path.replace(/\/+$/, ''));
  if (!base) return null;
  if (keepExt) return base;
  return base.endsWith('.code-workspace') ? base.slice(0, -15) : splitExt(base).stem;
}

const EDITORS: [string, string, string][] = [
  ['vscode', 'VS Code', 'Code'],
  ['cursor', 'Cursor', 'Cursor'],
  ['windsurf', 'Windsurf', 'Windsurf'],
  ['vscodium', 'VSCodium', 'VSCodium']
];

/** Folder names from a VS Code style `history.recentlyOpenedPathsList` value. */
export function foldersFromRecentList(json: string): string[] {
  try {
    const parsed = JSON.parse(json) as { entries?: Record<string, unknown>[] };
    const out: string[] = [];
    for (const e of parsed.entries ?? []) {
      const uri =
        typeof e.folderUri === 'string'
          ? e.folderUri
          : isObj(e.workspace) && typeof e.workspace.configPath === 'string'
            ? e.workspace.configPath
            : null;
      const name = uri ? nameFromUri(uri) : null;
      if (name) out.push(name);
    }
    return out;
  } catch {
    return [];
  }
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Folder names from an editor's storage.json: profile, backup and window lists. */
export function foldersFromStorageJson(json: string): string[] {
  try {
    const s = JSON.parse(json) as Record<string, unknown>;
    const uris: string[] = [];
    const pa = s.profileAssociations;
    if (isObj(pa) && isObj(pa.workspaces)) uris.push(...Object.keys(pa.workspaces));
    const bw = s.backupWorkspaces;
    if (isObj(bw) && Array.isArray(bw.folders))
      for (const f of bw.folders)
        if (isObj(f) && typeof f.folderUri === 'string') uris.push(f.folderUri);
    const ws = s.windowsState;
    if (isObj(ws)) {
      const wins = [
        ws.lastActiveWindow,
        ...(Array.isArray(ws.openedWindows) ? ws.openedWindows : [])
      ];
      for (const w of wins) if (isObj(w) && typeof w.folder === 'string') uris.push(w.folder);
    }
    return uris.map((u) => nameFromUri(u)).filter((n): n is string => !!n);
  } catch {
    return [];
  }
}

/**
 * Where apps keep their settings, when it is not the Mac's ~/Library/Application Support:
 * AppData\Roaming on Windows. Editors, Bambu Studio and Slack use the same files under it.
 */
export interface AppSupport {
  support?: string;
}

/** VS Code, Cursor, Windsurf and VSCodium recent folders. */
export async function editorRecents(
  home: string,
  { support = join(home, ...SUPPORT) }: AppSupport = {}
): Promise<Recents[]> {
  const out: Recents[] = [];
  for (const [id, label, dir] of EDITORS) {
    const storage = join(support, dir, 'User', 'globalStorage');
    if (!(await exists(storage))) continue;
    if (support.startsWith(join(home, '.var/app') + '/')) {
      const root = await realpath(home).catch(() => null);
      if (
        !root ||
        (await realpath(storage).catch(() => null)) !== join(root, storage.slice(home.length))
      )
        continue;
      const files = await Promise.all(
        ['state.vscdb', 'state.vscdb-wal', 'state.vscdb-journal', 'storage.json'].map((name) =>
          lstat(join(storage, name)).catch(() => null)
        )
      );
      if (files.some((file) => file && !file.isFile())) continue;
    }
    const names: string[] = [];
    const db = await queryCopy(
      join(storage, 'state.vscdb'),
      "select value from ItemTable where key = 'history.recentlyOpenedPathsList'"
    );
    if (db.ok && db.value?.[0] && typeof db.value[0].value === 'string')
      names.push(...foldersFromRecentList(db.value[0].value));
    const json = await readFile(join(storage, 'storage.json'), 'utf8').catch(() => '');
    if (json) names.push(...foldersFromStorageJson(json));
    const unique = [...new Set(names)];
    if (unique.length > 0) out.push({ app: id, label, kind: 'recent-project', names: unique });
  }
  return out;
}

/** Bambu Studio's recent 3D print projects, from its JSON (or older INI) config. */
export function bambuNames(text: string): string[] {
  const paths: string[] = [];
  const brace = text.indexOf('{');
  let parsed = false;
  if (brace >= 0) {
    try {
      const j = JSON.parse(text.slice(brace)) as Record<string, unknown>;
      parsed = true;
      if (isObj(j.recent_projects))
        for (const v of Object.values(j.recent_projects)) if (typeof v === 'string') paths.push(v);
    } catch {
      // Not JSON: fall through to the INI form.
    }
  }
  if (!parsed) {
    const section = /^\[recent_projects\]\s*$([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(text);
    for (const line of section?.[1].split('\n') ?? []) {
      const m = /^\s*[^=]+=\s*(.+?)\s*$/.exec(line);
      if (m) paths.push(m[1]);
    }
  }
  return [...new Set(paths.map((p) => nameFromUri(p)).filter((n): n is string => !!n))];
}

export async function bambuRecents(
  home: string,
  { support = join(home, ...SUPPORT) }: AppSupport = {}
): Promise<Recents[]> {
  const text = await readFile(join(support, 'BambuStudio', 'BambuStudio.conf'), 'utf8').catch(
    () => ''
  );
  const names = text ? bambuNames(text) : [];
  return names.length
    ? [{ app: 'bambu', label: 'Bambu Studio', kind: 'recent-project', names }]
    : [];
}

/** DaVinci Resolve keeps one folder per project on disk; the folder name is the project name. */
export async function davinciRecents(home: string): Promise<Recents[]> {
  const users = join(
    home,
    ...SUPPORT,
    'Blackmagic Design',
    'DaVinci Resolve',
    'Resolve Disk Database',
    'Resolve Projects',
    'Users'
  );
  const r = await list(users);
  if (!r.ok) return [];
  const names: string[] = [];
  for (const u of r.entries) {
    if (!u.isDirectory()) continue;
    const p = await list(join(users, u.name, 'Projects'));
    if (p.ok)
      for (const e of p.entries) if (e.isDirectory() && !e.name.startsWith('.')) names.push(e.name);
  }
  return names.length
    ? [
        {
          app: 'davinci',
          label: 'DaVinci Resolve',
          kind: 'recent-project',
          names: [...new Set(names)]
        }
      ]
    : [];
}

/** Slack workspace names from Slack's own state file. Names only, never messages. */
export function slackNames(json: string): string[] {
  try {
    const s = JSON.parse(json) as Record<string, unknown>;
    const ws = s.workspaces;
    if (!isObj(ws)) return [];
    return [
      ...new Set(
        Object.values(ws)
          .map((w) => (isObj(w) && typeof w.name === 'string' ? w.name.trim() : ''))
          .filter(Boolean)
      )
    ];
  } catch {
    return [];
  }
}

export async function slackRecents(
  home: string,
  fullDisk: boolean,
  { support = join(home, ...SUPPORT) }: AppSupport = {}
): Promise<Recents[]> {
  const files = [join(support, 'Slack', 'storage', 'root-state.json')];
  // The App Store copy lives in a container, which macOS guards; only with Full Disk Access.
  if (fullDisk)
    files.push(
      join(
        home,
        'Library',
        'Containers',
        'com.tinyspeck.slackmacgap',
        'Data',
        ...SUPPORT,
        'Slack',
        'storage',
        'root-state.json'
      )
    );
  const names: string[] = [];
  for (const f of files) {
    const text = await readFile(f, 'utf8').catch(() => '');
    if (text) names.push(...slackNames(text));
  }
  return names.length
    ? [{ app: 'slack', label: 'Slack', kind: 'workspace', names: [...new Set(names)] }]
    : [];
}

/**
 * The file path a macOS bookmark points at, read from its path components.
 * Bookmarks are what the system's recent-documents lists store.
 */
export function bookmarkPath(data: Buffer): string | null {
  try {
    if (data.length < 64 || data.toString('latin1', 0, 4) !== 'book') return null;
    const header = data.readUInt32LE(12);
    const at = (offset: number) => header + offset;
    let toc = at(data.readUInt32LE(header));
    for (let guard = 0; guard < 8 && toc > 0 && toc + 20 <= data.length; guard++) {
      const count = data.readUInt32LE(toc + 16);
      for (let k = 0; k < count; k++) {
        const e = toc + 20 + k * 12;
        if (e + 12 > data.length) break;
        if (data.readUInt32LE(e) !== 0x1004) continue;
        const item = at(data.readUInt32LE(e + 4));
        const len = data.readUInt32LE(item);
        if (data.readUInt32LE(item + 4) !== 0x0601) return null;
        const parts: string[] = [];
        for (let o = 0; o < len; o += 4) {
          const s = at(data.readUInt32LE(item + 8 + o));
          const slen = data.readUInt32LE(s);
          if (data.readUInt32LE(s + 4) !== 0x0101) continue;
          parts.push(data.toString('utf8', s + 8, s + 8 + slen));
        }
        return '/' + parts.join('/');
      }
      const next = data.readUInt32LE(toc + 12);
      toc = next ? at(next) : 0;
    }
    return null;
  } catch {
    return null;
  }
}

/** Every bookmark blob anywhere inside a plist value, in order. */
export function bookmarksIn(value: PlistValue, out: Buffer[] = []): Buffer[] {
  if (Buffer.isBuffer(value)) {
    if (value.toString('latin1', 0, 4) === 'book') out.push(value);
  } else if (Array.isArray(value)) for (const v of value) bookmarksIn(v, out);
  else if (isDict(value)) for (const v of Object.values(value)) bookmarksIn(v, out);
  return out;
}

const SFL_DIR = [
  'Library',
  'Application Support',
  'com.apple.sharedfilelist',
  'com.apple.LSSharedFileList.ApplicationRecentDocuments'
];

/**
 * The system's per-app recent documents (Pages, Numbers, Keynote, Preview,
 * TextEdit, QuickTime, Xcode, Office...). macOS guards this folder, so it is
 * read only with Full Disk Access. File names only.
 */
export async function systemRecents(
  home: string,
  appName: (bundleId: string) => string,
  log: (m: string) => void
): Promise<Recents[]> {
  const dir = join(home, ...SFL_DIR);
  const r = await list(dir);
  if (!r.ok) {
    log(`recent-documents lists not readable (${r.reason})`);
    return [];
  }
  const files = r.entries.filter((e) => /\.sfl[234]$/.test(e.name));
  const lists = await mapLimit(files, 6, async (f): Promise<Recents | null> => {
    const plist = await readPlist(join(dir, f.name));
    if (plist === null) return null;
    const names = bookmarksIn(plist)
      .map(bookmarkPath)
      .map((p) => (p ? basename(p) : null))
      .filter((n): n is string => !!n);
    if (names.length === 0) return null;
    const bundle = f.name.replace(/\.sfl[234]$/, '');
    return { app: bundle, label: appName(bundle), kind: 'recent-doc', names: [...new Set(names)] };
  });
  return lists.filter((l): l is Recents => l !== null);
}

const OFFICE: [string, string][] = [
  ['com.microsoft.Word', 'Microsoft Word'],
  ['com.microsoft.Excel', 'Microsoft Excel'],
  ['com.microsoft.Powerpoint', 'Microsoft PowerPoint']
];

/** File names from an Office securebookmarks plist: its keys are the recent files' URLs. */
export function officeNames(plist: PlistValue): string[] {
  if (!isDict(plist)) return [];
  return [
    ...new Set(
      Object.keys(plist)
        .filter((k) => k.startsWith('file:'))
        .map((k) => nameFromUri(k, true))
        .filter((n): n is string => !!n)
    )
  ];
}

/** Microsoft Office recent files. Office keeps them in its container: Full Disk Access only. */
export async function officeRecents(home: string): Promise<Recents[]> {
  const out: Recents[] = [];
  for (const [bundle, label] of OFFICE) {
    const path = join(
      home,
      'Library',
      'Containers',
      bundle,
      'Data',
      'Library',
      'Preferences',
      `${bundle}.securebookmarks.plist`
    );
    if (!(await exists(path))) continue;
    const names = officeNames(await readPlist(path));
    if (names.length) out.push({ app: bundle, label, kind: 'recent-doc', names });
  }
  return out;
}

/** Zoom and Teams keep meeting history encrypted or in the cloud; there is no local count. */
export async function meetingAppsPresent(home: string): Promise<string[]> {
  const found: string[] = [];
  if (await exists(join(home, ...SUPPORT, 'zoom.us'))) found.push('Zoom');
  if (await exists(join(home, 'Library', 'Containers', 'com.microsoft.teams2')))
    found.push('Teams');
  return found;
}

/** Turns recent lists into items: one per name, and one count per app. */
export function recentItems(lists: Recents[], cap = 40): RawItem[] {
  const items: RawItem[] = [];
  for (const l of lists) {
    const appTokens = tokensFromName(l.label, 3);
    const names = l.names.slice(0, cap);
    const what =
      l.kind === 'workspace'
        ? 'workspaces'
        : l.kind === 'recent-doc'
          ? 'recent files'
          : 'recent projects';
    items.push({
      source: 'apps',
      kind: 'app-recents',
      key: l.app,
      label: l.label,
      text: `${l.label} lists ${fmt(l.names.length)} ${what}.`,
      weight: l.names.length,
      facts: { app: l.label, count: l.names.length, list: l.kind },
      tokens: appTokens
    });
    for (const name of names) {
      const text =
        l.kind === 'workspace'
          ? `Belongs to the ${name} workspace in ${l.label}.`
          : `Recently opened ${name} in ${l.label}.`;
      items.push({
        source: 'apps',
        kind: l.kind,
        key: `${l.app}:${name}`,
        label: name,
        text,
        weight: 1,
        facts: { app: l.label },
        tokens: [...new Set([...tokensFromName(name, 3), ...appTokens])]
      });
    }
  }
  return items;
}
