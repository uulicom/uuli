import { lstatSync, realpathSync, mkdirSync } from 'node:fs';
import { mkdir, opendir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, sep } from 'node:path';
import { credentialName } from '@uuli/funnel';
import { checkpointGit, cloudOnly } from '@uuli/platform';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { isolateByDefault, projectKey, treeKey } from '../folder-defaults.ts';
import { checkoutIdentity } from './checkout-identity.ts';
import { changesDir, hashOf, newId } from './journal.ts';
import { sessionOf } from './session.ts';
import { checkWrite, addable, writeRoots } from './write-scope.ts';
import { NOT_WALKED, titlesOnlyAt } from './scope.ts';
import { cloneInto, SNAPSHOT_MAX } from './snapshot.ts';
import {
  checkoutRegistration,
  commonDir,
  linked,
  snapshotWorktreeTree,
  type Worktree
} from './worktree.ts';
import { gitFileName } from './worktree-paths.ts';

export type Entry = { oid: string; mode: string };
export type Entries = Map<string, Entry>;
export type Shot = { tree: string; entries: Entries };
export class CheckpointError extends Error {}
export function requireState(
  value: unknown,
  message = 'This checkout changed. Refresh the review and try again.'
): asserts value {
  if (!value) throw new CheckpointError(message);
}
const skipped = new Set(
  [...NOT_WALKED, '.svelte-kit', '.turbo', '.wrangler'].map((s) => s.toLowerCase())
);
export function visibleName(file: string) {
  return (
    gitFileName(file) &&
    file.length <= 2048 &&
    !/[\\\p{Cc}\p{Cf}]/u.test(file) &&
    !file.split('/').some((p) => skipped.has(p.toLowerCase())) &&
    !credentialName(basename(file)) &&
    !/\.(p12|pfx|kdbx|keychain|keychain-db|gpg|asc)$/i.test(file)
  );
}

const info = (path: string) => lstatSync(path, { throwIfNoEntry: false });
const MAX_BYTES = 64 * 1024 * 1024;
export function ordinary(folder: string, file: string, access: AccessChoice) {
  if (!visibleName(file)) return false;
  const full = join(folder, file);
  const checked = checkWrite(full, access, [{ path: folder, kind: 'code', session: true }], true);
  if (!checked.ok || checked.path !== full || titlesOnlyAt(full, access)) return false;
  let path = folder;
  for (const part of file.split('/').slice(0, -1)) {
    path = join(path, part);
    const dir = info(path);
    if (dir && (!dir.isDirectory() || info(join(path, '.git')))) return false;
  }
  const st = info(full);
  return !st || (st.isFile() && st.nlink === 1 && st.size <= MAX_BYTES);
}

export async function checkpointSpace(chat: string, member?: string) {
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  if (!access?.liveReads || !access.aiReadsText || !access.liveWrites || access.privateMode) return;
  const active = sessionOf(chat);
  const primary =
    active?.worktree ?? (!active ? await mem.getSetting<Worktree>(treeKey(chat)) : null);
  const group = primary?.companions?.length
    ? await (await import('./workspace-group.ts')).groupFor(chat, primary)
    : [];
  const tree = member ? group.find((g) => g.id === member)?.tree : primary;
  if (member && !tree) return;
  const members =
    primary && group.length
      ? [{ id: '', name: basename(primary.source) }, ...group.map(({ id, name }) => ({ id, name }))]
      : undefined;
  if (tree && !linked(tree)) return;
  const root = tree?.folder ?? active?.folder ?? (await mem.getSetting<string>(projectKey(chat)));
  if (!root) return;
  const project = addable(root, access);
  if (!project.ok || titlesOnlyAt(project.path, access)) return;
  const folder = project.path;
  if ((tree && folder !== tree.folder) || (active && (primary?.folder ?? folder) !== active.folder))
    return;
  const writable =
    !!active ||
    !!tree ||
    (writeRoots(access).some((r) => r.path === folder) &&
      (project.kind !== 'code' || !(await isolateByDefault(chat))));
  if (!writable && project.kind !== 'code') return;
  const common = commonDir(folder);
  if (!common && info(join(folder, '.git'))) return;
  if (common && (!addable(dirname(common), access).ok || titlesOnlyAt(dirname(common), access)))
    return;
  const reg = common && checkoutRegistration(folder, common);
  if (common && !reg) return;
  const identity = () =>
    [folder, ...(common && reg ? [common, reg] : [])].map((d) => checkoutIdentity(d));
  const ids = identity();
  if (ids.some((s) => !s)) return;
  const stamp = ids.join('|');
  const current = () =>
    (!member || (!!primary && linked(primary) && !!tree && linked(tree))) &&
    identity().join('|') === stamp &&
    (sessionOf(chat)?.id ?? null) === (active?.id ?? null) &&
    (common ? checkoutRegistration(folder, common) === reg : !info(join(folder, '.git')));
  const exists = await mem.db.query('select id from chats where id=$1 and archived_at is null', [
    chat
  ]);
  if (!exists.rows.length) return;
  const git = common && reg ? await checkpointGit(folder, common, reg) : null;
  const allowed = (file: string) => ordinary(folder, file, access);
  const permitted = (file: string) =>
    visibleName(file) && !titlesOnlyAt(join(folder, file), access);
  return {
    chat,
    folder,
    common,
    git,
    stamp,
    allowed,
    permitted,
    current,
    tree,
    active,
    writable,
    member,
    members
  };
}
export type Space = NonNullable<Awaited<ReturnType<typeof checkpointSpace>>>;
function localRoot() {
  mkdirSync(changesDir(), { recursive: true, mode: 0o700 });
  return join(realpathSync(changesDir()), 'turns');
}
export function privateCopy(key: string) {
  requireState(/^k[a-z0-9]+$/.test(key));
  return join(localRoot(), key);
}
export async function removeCopy(key: string) {
  await rm(privateCopy(key), { recursive: true, force: true });
}

// Non-Git projects have no index. Only copy ordinary files, bounded by both
// count and total bytes. Each stored file is rechecked against its digest.
async function copy(space: Space) {
  const files: string[] = [];
  let bytes = 0;
  async function walk(root: string, prefix: string) {
    requireState(realpathSync(root) === root && prefix.length <= 2048);
    for await (const item of await opendir(root)) {
      const file = prefix + item.name;
      if (!space.permitted(file)) continue;
      const path = join(root, item.name);
      if (item.isDirectory() && !info(join(path, '.git'))) await walk(path, file + '/');
      else if (item.isFile() && space.allowed(file)) {
        bytes += lstatSync(path).size;
        requireState(files.length < SNAPSHOT_MAX && bytes <= 512 * 1024 * 1024);
        files.push(file);
      }
    }
  }
  await walk(space.folder, '');
  requireState(!(await cloudOnly(files.map((f) => join(space.folder, f)))).size);
  const tree = newId('k');
  const dest = privateCopy(tree);
  try {
    const data = join(dest, 'files');
    await mkdir(data, { recursive: true, mode: 0o700 });
    requireState(
      await cloneInto(
        space.folder,
        data,
        files.map((f) => f.split('/').join(sep))
      )
    );
    const entries: Entries = new Map();
    for (const file of files) {
      const path = join(data, file);
      const st = lstatSync(path);
      requireState(st.isFile() && st.size <= MAX_BYTES && realpathSync(path) === path);
      entries.set(file, {
        oid: hashOf(await readFile(path)),
        mode: st.mode & 0o111 ? '100755' : '100644'
      });
    }
    await writeFile(join(dest, 'manifest.json'), JSON.stringify([...entries]), { mode: 0o600 });
    return { tree, entries };
  } catch (e) {
    await removeCopy(tree);
    throw e;
  }
}

export async function capture(space: Space): Promise<Shot> {
  requireState(space.current());
  if (!space.git) return copy(space);
  const tree = await snapshotWorktreeTree(space.folder, space.allowed);
  requireState(
    tree && space.current(),
    'Uuli couldn’t safely read this checkout. Check file access and try again.'
  );
  return space.git.tree(tree, space.permitted);
}

export async function stored(space: Space, tree: string): Promise<Shot> {
  const entries: Entries = space.git
    ? await space.git.read(tree)
    : new Map(JSON.parse(await readFile(join(privateCopy(tree), 'manifest.json'), 'utf8')));
  for (const path of entries.keys()) if (!space.permitted(path)) entries.delete(path);
  return { tree, entries };
}

export async function loadBytes(space: Space, shot: Shot, file: string) {
  const entry = shot.entries.get(file);
  if (!entry) return null;
  requireState(space.current() && space.allowed(file));
  if (space.git) return space.git.blob(entry.oid);
  const path = join(privateCopy(shot.tree), 'files', file);
  const st = lstatSync(path);
  requireState(st.isFile() && st.size <= MAX_BYTES && realpathSync(path) === path);
  const data = await readFile(path);
  requireState(hashOf(data) === entry.oid);
  return data;
}
