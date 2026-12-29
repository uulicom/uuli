// Where a chat's read tools may reach: the home folder and the picked folders, less a fixed list
// of exclusions checked here, in code, on the real path, so a link cannot lead out. A scratch copy
// reaches its invented home only. docs/decisions/2026-12-07_a-chat-reads-the-mac-live.md
import { sourceSettings } from '#lib/capabilities.ts';
import { realpathSync, statSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { AccessChoice } from '@uuli/contract';
import { credentialName } from '@uuli/funnel';
import { uuliHome } from '@uuli/memory';
import { logsDir, os } from '@uuli/platform';
import { isScratchCopy, readHome } from '../homes.ts';

/** Why a path is out of reach, in words the AI can pass on. Never whether it exists. */
export const REFUSED = {
  outside: 'That place is outside what Uuli opens: your home folder and the folders you picked.',
  library:
    os === 'win32'
      ? 'Uuli never opens AppData. It contains private app data and account settings.'
      : 'Uuli never opens the Library folder: it holds Mail, Messages, keychains and app data. Ask about your messages or calendar instead.',
  dot: 'This path is private. For installed skills, use list_skills or use_skill if available. For past AI sessions, use search_ai_sessions or read_ai_session if available.',
  git: "Uuli never opens a repo's .git folder. Ask for the repo's history instead.",
  secret: 'Uuli never opens protected key or environment files.',
  uuli: 'Uuli never opens its own data or logs. Ask about what Uuli knows instead.',
  none: 'Uuli is not reading a home folder in this copy.',
  titles: `That folder is set to titles and dates only. Change its setting in ${sourceSettings} > Your folders.`
} as const;

export type Refusal = keyof typeof REFUSED;

/** Names never shown in a listing or walked by a search; a file there still opens by its path. */
export const NOT_WALKED = new Set([
  'node_modules',
  'target',
  'build',
  'dist',
  'vendor',
  'Pods',
  'DerivedData',
  '.Trash',
  '.git'
]);

/** Extensions of key stores and password databases, beyond what `credentialName` reads. */
const KEY_STORE = /\.(p12|pfx|kdbx|keychain|keychain-db|gpg|asc)$/i;

/**
 * A file's size in bytes, or undefined when it is not a file or cannot be read. Only a name the
 * key rule judges by size ("deck.key": a Keynote file from 16 KB) is looked at.
 */
function bytesOf(path: string, name: string): number | undefined {
  if (!/\.key$/i.test(name)) return undefined;
  try {
    const st = statSync(path, { throwIfNoEntry: false });
    return st?.isFile() ? st.size : undefined;
  } catch {
    return undefined;
  }
}

/** The real path, or the path as given when it does not exist (it is then checked as written). */
function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** True when `path` is `root` or inside it. */
export function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** The folders a chat may read from, real paths, home first. Empty when this copy reads none. */
export function roots(access: Pick<AccessChoice, 'folders'> | null): string[] {
  const home = readHome();
  if (!home) return [];
  const homeReal = real(home);
  // A scratch copy reads its invented home only, never a picked folder of the owner's.
  const picked = isScratchCopy() || process.env.UULI_SCAN_HOME ? [] : (access?.folders ?? []);
  const out = [homeReal];
  for (const f of picked) {
    const r = real(f.startsWith('~/') ? join(home, f.slice(2)) : f);
    if (!out.some((o) => inside(o, r))) out.push(r);
  }
  return out;
}

/** A path as the AI wrote it, made absolute: `~` is the home folder, a bare name is under it. */
export function expand(path: string, home: string): string {
  const p = path.trim();
  if (p === '~' || p === '') return home;
  if (p.startsWith('~/') || (os === 'win32' && p.startsWith('~\\'))) return join(home, p.slice(2));
  return isAbsolute(p) ? p : join(home, p);
}

/** The same path as the user would write it: under the home folder, with `~`. */
export function shown(path: string, home: string | null): string {
  if (!home) return path;
  const homeReal = real(home);
  for (const h of [homeReal, resolve(home)])
    if (inside(h, path)) {
      const rel = relative(h, path);
      return rel ? `~/${rel.split(sep).join('/')}` : '~';
    }
  return path;
}

// Project links are display identifiers. Permissions still recheck checkout identity.
export function projectLink(value: string) {
  const home = readHome();
  if (!home || !value || (!isAbsolute(value) && !value.startsWith('~/'))) return value;
  try {
    return shown(real(expand(value, home)), home);
  } catch {
    return shown(expand(value, home), home);
  }
}
export function ordinaryWindowsName(part: string) {
  return (
    !/[\\/:<>|?*"\x00-\x1f]|[ .]$/.test(part) &&
    !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part)
  );
}

/** A drive path without DOS devices, ambiguous suffixes or secondary data streams. */
export function ordinaryWindowsPath(path: string): boolean {
  if (!/^[a-z]:[\\/]/i.test(path)) return false;
  return path.slice(3).split(/[\\/]/).every(ordinaryWindowsName);
}

/**
 * Why one real path is refused, or null when it may be read. `homeReal` is the real home. `bytes`
 * is the size of a file on its way to a path that does not exist yet (a move's new place); a file
 * that is there is judged by its own size.
 */
export function refusalOf(path: string, homeReal: string, bytes?: number): Refusal | null {
  // Match Windows' case-insensitive names, even for a destination that does
  // not exist yet. Never open alternate streams, device names or aliased paths.
  if (os === 'win32' && !ordinaryWindowsPath(path)) return 'outside';
  const own = [uuliHome(), logsDir()].map(real);
  if (own.some((o) => inside(o, path))) return 'uuli';
  if (inside(homeReal, path)) {
    const first = relative(homeReal, path).split(sep)[0] ?? '';
    if (first === 'Library' || (os === 'win32' && first.toLowerCase() === 'appdata'))
      return 'library';
    if (first.startsWith('.')) return 'dot';
    // A scan copy's invented web pages stand in for sites, read only through read_page.
    if (process.env.UULI_SCAN_HOME && inside(join(homeReal, 'Sites', 'web'), path))
      return 'outside';
  }
  const parts = path.split(sep);
  if (parts.some((p) => (os === 'win32' ? p.toLowerCase() : p) === '.git')) return 'git';
  const name = basename(path);
  // The funnel's one key rule, with the file's size: a Keynote deck is not a key.
  if (credentialName(name, bytesOf(path, name) ?? bytes) || KEY_STORE.test(name)) return 'secret';
  return null;
}

export type Checked =
  { ok: true; path: string; home: string; homeReal: string } | { ok: false; why: Refusal };

/**
 * Whether the chat may read `asked`: inside a root, and no exclusion on the path as written nor
 * on the real path it leads to. A path that does not exist passes here; reading it then says so.
 * `bytes`: the size of the file a move takes there, for a place that does not exist yet.
 */
export function check(
  asked: string,
  access: Pick<AccessChoice, 'folders'> | null,
  bytes?: number
): Checked {
  const home = readHome();
  const all = roots(access);
  if (!home || !all.length) return { ok: false, why: 'none' };
  const homeReal = all[0];
  const written = resolve(expand(asked, home));
  // The path as written first, so a refused name says nothing about what it leads to.
  const lexical = inside(resolve(home), written)
    ? join(homeReal, relative(resolve(home), written))
    : written;
  const early = refusalOf(lexical, homeReal, bytes);
  if (early) return { ok: false, why: early };
  const path = real(lexical);
  if (!all.some((r) => inside(r, path))) return { ok: false, why: 'outside' };
  const why = refusalOf(path, homeReal, bytes);
  return why ? { ok: false, why } : { ok: true, path, home, homeReal };
}

/**
 * True when `path` (a real path `check` gave) is in a folder the user set to "Titles and dates
 * only" (`AccessChoice.titlesOnly`): a chat lists it, never opens its text.
 */
export function titlesOnlyAt(
  path: string,
  access: Pick<AccessChoice, 'titlesOnly'> | null
): boolean {
  const home = readHome();
  const folders = access?.titlesOnly ?? [];
  if (!home || !folders.length) return false;
  return folders.some((f) => {
    const written = f.startsWith('~/') ? join(home, f.slice(2)) : f;
    return inside(real(written), path) || inside(resolve(written), path);
  });
}
