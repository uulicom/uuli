// Where a chat may change files: only in the folders the user added for writing and in a work
// session's folder, never where a read is refused, and never inside `.git`, a built folder, a key
// or secrets file, Uuli's own data or through a link. Checked here, in code, on the real path.
// docs/decisions/2026-12-07_uuli-writes-on-the-mac.md
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { AccessChoice, WriteFolder } from '@uuli/contract';
import { AI_FILES } from '@uuli/funnel';
import { uuliHome } from '@uuli/memory';
import { logsDir, os } from '@uuli/platform';
import { readHome } from '../homes.ts';
import { check, expand, NOT_WALKED, REFUSED, roots, shown, type Refusal } from './scope.ts';

/** The largest text file a chat changes, and the most new text one change carries. */
export const WRITE_MAX_BYTES = 1024 * 1024;
/** The largest file of any kind a chat deletes or replaces (its bytes are kept for Undo). A move has none. */
export const ANY_MAX_BYTES = 100 * 1024 * 1024;
export const NEW_TEXT_MAX = 400 * 1024;

/** Why a write is refused, in words the AI can pass on. Never whether something exists. */
export const WRITE_REFUSED = {
  ...REFUSED,
  notAdded:
    'Uuli changes files only in the folders you added for that, or in the folder of a work session in this chat. You can add this folder in Settings, or start a work session in it here.',
  built: 'Uuli never changes files in node_modules or other built folders.',
  link: 'That path is a link, and Uuli never writes through a link.',
  notText:
    'That kind of file is not text, so it is not written as text. Use design_file and finish_file for custom formats. For a simple document use make_document. To move, rename or delete any file use move_file or delete_file.',
  big: 'That file is too big: Uuli changes text files up to 1 MB and other files up to 100 MB.',
  folder: 'That is a folder, not a file.',
  root: 'Uuli never replaces or deletes the folder itself.'
} as const;

export type WriteRefusal = keyof typeof WRITE_REFUSED;

/** A folder a chat may write in now, as a real path. `session`: the work session's folder. */
export interface WriteRoot {
  path: string;
  kind: WriteFolder['kind'];
  session?: true;
}

/**
 * Kinds of file that are never text: a text write is refused for them, whatever the folder.
 * Moving, renaming, deleting and making a document take any kind.
 */
const NOT_TEXT = new Set([
  'pdf',
  'doc',
  'docx',
  'odt',
  'xls',
  'xlsx',
  'ods',
  'ppt',
  'pptx',
  'odp',
  'pages',
  'numbers',
  'key',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'heic',
  'webp',
  'tiff',
  'bmp',
  'ico',
  'zip',
  'gz',
  'tgz',
  'bz2',
  'xz',
  '7z',
  'rar',
  'dmg',
  'pkg',
  'iso',
  'mp3',
  'm4a',
  'wav',
  'aiff',
  'flac',
  'mp4',
  'mov',
  'm4v',
  'webm',
  'avi',
  'mkv',
  'sqlite',
  'db',
  'woff',
  'woff2',
  'ttf',
  'otf',
  'epub'
]);

/** Whether a path's kind of file is never text. */
export const notText = (path: string): boolean =>
  NOT_TEXT.has(extname(path).slice(1).toLowerCase());

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * A path whose last parts may not exist yet: the real path of its nearest folder that does, with
 * the rest added as written, so a link anywhere above a new file is followed before it is judged.
 */
export function realOfNew(path: string): string {
  const rest: string[] = [];
  let d = resolve(path);
  while (!existsSync(d) && d !== dirname(d)) {
    rest.unshift(basename(d));
    d = dirname(d);
  }
  return join(real(d), ...rest);
}

/** A folder's kind: code when it holds `.git`. */
export const kindOf = (path: string): WriteFolder['kind'] =>
  existsSync(join(path, '.git')) ? 'code' : 'everyday';

/** The everyday write folders every setup starts with (what the user asks for lands at once). */
export const DEFAULT_WRITE_FOLDERS = ['Documents', 'Desktop', 'Downloads'];

/**
 * The write folders: the saved list, and until `writeDefaults` is saved, Documents, Desktop and
 * Downloads of the home Uuli reads, where they are real folders.
 */
export function writeFoldersOf(
  access: Pick<AccessChoice, 'writeFolders' | 'writeDefaults'> | null
): WriteFolder[] {
  const saved = access?.writeFolders ?? [];
  const home = readHome();
  if (access?.writeDefaults === true || !home) return saved;
  const defaults = DEFAULT_WRITE_FOLDERS.map((n) => join(home, n)).filter((p) => {
    const info = lstatOrNull(p);
    return !!info?.isDirectory() && !info.isSymbolicLink();
  });
  return [
    ...defaults
      .filter((p) => !saved.some((f) => real(f.path) === real(p)))
      .map((p) => ({ path: real(p), kind: 'everyday' as const })),
    ...saved
  ];
}

/**
 * The folders a chat may write in: the write folders a read may also reach, and the work
 * session's folder. A scratch copy reaches only its invented home, so only folders in it.
 */
export function writeRoots(
  access: Pick<AccessChoice, 'folders' | 'writeFolders' | 'writeDefaults'> | null,
  session?: string | null
): WriteRoot[] {
  const home = readHome();
  if (!home || !roots(access).length) return [];
  const out: WriteRoot[] = [];
  const add = (path: string, kind: WriteFolder['kind'], s: boolean) => {
    const c = check(path, access);
    if (!c.ok || c.path === c.homeReal) return;
    if (out.some((o) => o.path === c.path)) {
      if (s) out.find((o) => o.path === c.path)!.session = true;
      return;
    }
    out.push({ path: c.path, kind, ...(s ? { session: true as const } : {}) });
  };
  if (session) add(session, 'code', true);
  for (const f of writeFoldersOf(access)) add(expand(f.path, home), kindOf(real(f.path)), false);
  return out;
}

export type WriteChecked =
  | { ok: true; path: string; root: WriteRoot; home: string; exists: boolean }
  | { ok: false; why: WriteRefusal };

/**
 * Whether a chat may change `asked`: a read may reach it, it is inside a write root on its real
 * path, no part of it is `.git` or a built folder, it is not a link, a folder or over 1 MB. A text
 * write (`any` false) is refused for a kind of file that is never text; a delete or a document
 * (`any` true) takes any kind up to 100 MB; a move (`any` 'move') any kind and any size, as it is
 * only a rename. A path that does not exist yet passes, its folders made when it is written.
 * `bytes`: the size of the file a move takes to a place that does not exist yet, so the key rule
 * judges it as the file it is (`check` in scope.ts).
 */
export function checkWrite(
  asked: string,
  access: Pick<AccessChoice, 'folders' | 'writeFolders'> | null,
  writable: WriteRoot[],
  any: boolean | 'move' = false,
  bytes?: number,
  autoFolder?: string
): WriteChecked {
  const home = readHome();
  if (!home) return { ok: false, why: 'none' };
  const c = check(asked, access, bytes);
  if (!c.ok) return { ok: false, why: c.why };
  // The read check followed links for a path that exists; a new one is followed to its folder.
  const path = existsSync(c.path) ? c.path : realOfNew(c.path);
  const again = check(path, access, bytes);
  if (!again.ok) return { ok: false, why: again.why as Refusal };
  // A nested folder has its own permission. An active work session keeps priority.
  const root = writable
    .filter((r) => inside(r.path, path))
    .sort((a, b) => Number(!!b.session) - Number(!!a.session) || b.path.length - a.path.length)[0];
  if (!root) return { ok: false, why: 'notAdded' };
  if (path === root.path) return { ok: false, why: 'root' };
  const parts = relative(root.path, path).split(sep);
  // Any depth, any case: on a Mac's disk ".GIT" is the same folder.
  if (parts.some((p) => p.toLowerCase() === '.git')) return { ok: false, why: 'git' };
  if (!(root.session && root.path === autoFolder) && parts.some((p) => NOT_WALKED.has(p)))
    return { ok: false, why: 'built' };
  // The path as written must not be a link either: a link inside the folder to a file inside it
  // would still be written through.
  const written = resolve(expand(asked, home));
  for (const p of new Set([written, path])) {
    const info = lstatOrNull(p);
    if (info?.isSymbolicLink()) return { ok: false, why: 'link' };
  }
  // Existing and dangling links inside a checkout cannot redirect a later
  // write. Components above the checkout may be platform aliases (/var).
  if (root.session) {
    const lexical = inside(root.path, written) ? written : path;
    let dir = root.path;
    for (const part of relative(root.path, lexical).split(sep).slice(0, -1)) {
      dir = join(dir, part);
      const parent = lstatOrNull(dir);
      if (parent && !parent.isDirectory()) return { ok: false, why: 'link' };
    }
  }
  const info = lstatOrNull(path);
  if (info?.isDirectory()) return { ok: false, why: 'folder' };
  if (root.session && info && (!info.isFile() || info.nlink !== 1))
    return { ok: false, why: 'link' };
  if (info && any !== 'move' && info.size > (any ? ANY_MAX_BYTES : WRITE_MAX_BYTES))
    return { ok: false, why: 'big' };
  if (!any && notText(path)) return { ok: false, why: 'notText' };
  return { ok: true, path, root, home, exists: !!info };
}

function lstatOrNull(p: string) {
  try {
    return lstatSync(p);
  } catch {
    return null;
  }
}

/** Files that run when a tool or a person starts something in the folder. */
const RUNS_NAMES = new Set([
  'makefile',
  'gnumakefile',
  'justfile',
  'taskfile.yml',
  '.envrc',
  '.npmrc',
  'dockerfile',
  'procfile',
  'build.rs',
  'setup.py',
  'conftest.py',
  '.pnpmfile.cjs',
  '.yarnrc',
  '.yarnrc.yml',
  '.gitattributes',
  '.gitmodules',
  '.pre-commit-config.yaml',
  'lefthook.yml',
  '.lefthook.yml',
  '.gitlab-ci.yml'
]);
/**
 * Folders, at any depth, whose files a tool runs or obeys when the folder is opened or used: git's
 * own folder and hooks, editor and container settings, CI.
 */
const TOOL_FOLDERS = [
  '.git',
  '.githooks',
  '.husky',
  '.vscode',
  '.idea',
  '.zed',
  '.devcontainer',
  '.circleci'
];
const RUNS_EXT =
  /\.(sh|bash|zsh|fish|command|ps1|bat|cmd|psm1|vbs|vbe|wsf|wsh|hta|reg|lnk|scr|exe|msi|com)$/i;
/** Lists of what a project installs. */
const DEPENDENCY_FILES = new Set([
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lockb',
  'cargo.toml',
  'cargo.lock',
  'requirements.txt',
  'pyproject.toml',
  'pipfile',
  'pipfile.lock',
  'poetry.lock',
  'go.mod',
  'go.sum',
  'gemfile',
  'gemfile.lock',
  'composer.json',
  'composer.lock',
  'podfile',
  'podfile.lock',
  'package.swift'
]);
/** Folders whose files steer an AI app or run on a git event. */
const AI_FOLDERS = ['.claude', '.cursor', '.codex', '.windsurf', '.gemini'];

/** The part of a package.json a key names, as text, or null when it cannot be read. */
function pkgPart(text: string | null, key: string): string | null {
  if (text === null) return null;
  try {
    return JSON.stringify((JSON.parse(text) as Record<string, unknown>)[key] ?? null);
  } catch {
    return 'unreadable';
  }
}

/**
 * Why a change needs a second look, in Uuli's words, or null. A file that runs or configures a
 * tool, an AI instruction file and a dependency list always wait for Apply, in a work session too,
 * with this line shown: each runs later outside the box. Judged by the path, at any depth, and for
 * a package.json by its scripts and dependencies. `rel` is the path inside its folder; `before`
 * and `after` the text, both null for a move (judged as a new file there).
 */
export function secondLook(
  rel: string,
  before: string | null,
  after: string | null,
  executable: boolean
): string | null {
  const parts = rel.split(/[\\/]/).map((p) => p.toLowerCase());
  const name = parts.at(-1) ?? '';
  const dirs = parts.slice(0, -1);
  if (AI_FILES.has(name) || dirs.some((p) => AI_FOLDERS.includes(p)))
    return 'This is an AI instruction file: a change here steers your other AI apps.';
  if (parts.some((p) => TOOL_FOLDERS.includes(p)) || name === '.git')
    return 'This configures a tool that runs code here (git, an editor, a container or CI): it runs later, outside the box.';
  if (name === '.cursorrules' || name === '.windsurfrules' || name === 'copilot-instructions.md')
    return 'This is an AI instruction file: a change here steers your other AI apps.';
  if (name === 'package.json') {
    if (before === null && after === null)
      return "This moves a package's scripts: commands that run.";
    if (pkgPart(before, 'scripts') !== pkgPart(after, 'scripts'))
      return "This changes the package's scripts: commands that run.";
    for (const k of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'])
      if (pkgPart(before, k) !== pkgPart(after, k))
        return 'This changes what the project installs.';
    return null;
  }
  if (DEPENDENCY_FILES.has(name) || /^requirements.*\.txt$/.test(name))
    return 'This changes what the project installs.';
  if (
    executable ||
    RUNS_NAMES.has(name) ||
    RUNS_EXT.test(name) ||
    dirs.some((p, i) => p === '.github' && dirs[i + 1] === 'workflows')
  )
    return 'This file runs: a change here runs as a program later.';
  return null;
}

/** Why a folder cannot be added for writing, or null. */
export type AddRefusal = 'home' | 'library' | 'dot' | 'uuli' | 'outside' | 'missing' | 'file';

export const ADD_REFUSED: Record<AddRefusal, string> = {
  home: 'Uuli never changes files across your whole home folder. Add one folder inside it.',
  library:
    os === 'win32'
      ? 'Uuli never changes the AppData folder.'
      : 'Uuli never changes the Library folder.',
  dot: 'Uuli never changes hidden settings folders.',
  uuli: 'Uuli never changes its own data.',
  outside: 'That folder is outside what Uuli opens: your home folder and the folders you picked.',
  missing: 'There is no folder at that path.',
  file: 'That is a file. Add the folder it is in.'
};

/**
 * Whether the user may add `asked` as a writing folder: a folder a read reaches, never the home
 * folder itself, `~/Library`, a dot-folder of the home or Uuli's own data. Its kind comes back too.
 */
export function addable(
  asked: string,
  access: Pick<AccessChoice, 'folders'> | null
):
  | { ok: true; path: string; shown: string; kind: WriteFolder['kind'] }
  | { ok: false; why: AddRefusal } {
  const home = readHome();
  if (!home) return { ok: false, why: 'outside' };
  const c = check(asked, access);
  if (!c.ok)
    return {
      ok: false,
      why:
        c.why === 'library' || c.why === 'dot' || c.why === 'uuli'
          ? c.why
          : c.why === 'git' || c.why === 'secret'
            ? 'dot'
            : 'outside'
    };
  if ([uuliHome(), logsDir()].map(real).some((o) => inside(o, c.path) || inside(c.path, o)))
    return { ok: false, why: 'uuli' };
  if (c.path === c.homeReal) return { ok: false, why: 'home' };
  const info = lstatOrNull(c.path);
  if (!info) return { ok: false, why: 'missing' };
  if (!info.isDirectory()) return { ok: false, why: 'file' };
  return { ok: true, path: c.path, shown: shown(c.path, home), kind: kindOf(c.path) };
}
