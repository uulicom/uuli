// Managed preview links never copy file contents. A separately approved worktree
// copy stays in the worktree when preview links are removed.
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  realpathSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join, relative } from 'node:path';
import { environmentPath, examplePath } from '../../chats/development.ts';
import { changesDir } from './journal.ts';
import { fileAt } from './development.ts';
import { unignoredPreviewFile, linked, linkedCheckout, type Worktree } from './worktree.ts';

type Entry = { tree: Worktree; name: string; inode: number; created: number };
type Lease = { entry: Entry; count: number; record: string };
const state = globalThis as typeof globalThis & { uuliPreviewLeases?: Map<string, Lease> };
const leases = (state.uuliPreviewLeases ??= new Map<string, Lease>());
type NativeLease = { folder: string; release: () => void };
const nativeState = globalThis as typeof globalThis & { uuliNativeLeases?: Set<NativeLease> };
const nativeLeases = (nativeState.uuliNativeLeases ??= new Set<NativeLease>());

export function releaseNativeFiles(folder: string) {
  for (const lease of nativeLeases) if (lease.folder === folder) lease.release();
}

// A turn borrows the same verified links as a preview. Neither owner can
// unlink files the other still uses. Recheck the grant after asynchronous Git work.
export async function linkNativeFiles(
  tree: Worktree,
  folder: string,
  files: string[],
  signal: AbortSignal,
  allowed: () => Promise<boolean>
) {
  if (signal.aborted || !files.length) return;
  const missing = missingPreviewFiles(tree, [{ name: '', files }]);
  const present = files.filter((f) => !missing.some((m) => m.file === f));
  if (!present.length) return;
  await checkPreviewFiles(tree, present);
  if (!(await allowed()) || signal.aborted) return;
  const held = linkPreviewFiles(tree, present);
  const lease: NativeLease = {
    folder,
    release: () => {
      signal.removeEventListener('abort', lease.release);
      nativeLeases.delete(lease);
      held.release();
    }
  };
  nativeLeases.add(lease);
  signal.addEventListener('abort', lease.release, { once: true });
  return { release: lease.release, partial: !!missing.length };
}

const ledger = () => join(changesDir(), 'preview-links');
export class PreviewFileError extends Error {}
class MissingFolder extends PreviewFileError {
  readonly folder: string;
  constructor(folder: string, file: string) {
    super(folder + '/ is missing on this branch. Cannot link ' + file + '.');
    this.folder = folder;
  }
}

// Only an absent directory can be omitted. Check every path even after a miss.
export function missingPreviewFiles(tree: Worktree, services: { name: string; files: string[] }[]) {
  const missing: { service: string; file: string; folder: string }[] = [];
  for (const service of services) {
    for (const file of service.files) {
      if (examplePath(file)) continue;
      try {
        destination(tree, file);
      } catch (e) {
        if (!(e instanceof MissingFolder)) throw e;
        missing.push({ service: service.name, file, folder: e.folder });
      }
    }
  }
  return missing;
}

function destination(tree: Worktree, name: string, releasing = false) {
  if (
    !environmentPath(name) ||
    examplePath(name) ||
    !(linked(tree) || (releasing && linkedCheckout(tree)))
  )
    throw new PreviewFileError('Check the selected private files and worktree in Folder Settings.');
  const path = join(tree.folder, name);
  let parent = tree.folder;
  for (const part of name.split('/').slice(0, -1)) {
    parent = join(parent, part);
    const stat = lstatSync(parent, { throwIfNoEntry: false });
    if (!stat) throw new MissingFolder(relative(tree.folder, parent), name);
    if (
      !stat.isDirectory() ||
      realpathSync(parent) !== parent ||
      lstatSync(join(parent, '.git'), { throwIfNoEntry: false })
    )
      throw new PreviewFileError(
        'A selected app path is not a directory, is linked or is in a nested repository in this checkout. Review ' +
          name +
          ' in Folder Settings.'
      );
  }
  return path;
}

function ours(entry: Entry, path: string) {
  const st = lstatSync(path, { throwIfNoEntry: false });
  return (
    st?.isSymbolicLink() &&
    st.ino === entry.inode &&
    st.birthtimeMs === entry.created &&
    readlinkSync(path) === join(entry.tree.source, entry.name)
  );
}

function clean(entry: Entry, record: string) {
  try {
    // A native turn can finish detached. Only remove the exact symlink we
    // created, after rechecking the registration and all parent directories.
    const path = destination(entry.tree, entry.name, true);
    if (ours(entry, path)) unlinkSync(path);
    unlinkSync(record);
  } catch {
    /* Keep the receipt for recovery. Never remove an unverified replacement. */
  }
}

// After an interrupted app exit, remove only links with the same checkout,
// identity and target. The receipt contains paths and metadata only.
export function recoverPreviewFiles() {
  let files: string[];
  try {
    files = readdirSync(ledger());
  } catch {
    return;
  }
  for (const file of files) {
    if (!/^[a-f0-9-]{36}\.json$/.test(file)) continue;
    const record = join(ledger(), file);
    try {
      const entry: Entry = JSON.parse(readFileSync(record, 'utf8'));
      if (!leases.has(join(entry.tree.folder, entry.name))) clean(entry, record);
    } catch {
      continue;
    }
  }
}

export async function projectPreviewFiles(folder: string, files: string[]) {
  const names = files.filter((name) => !examplePath(name));
  if (!names.length) return [];
  const { ignoredProjectFiles } = await import('./commit.ts');
  if (!(await ignoredProjectFiles(folder, names)))
    throw new PreviewFileError(
      'Check that selected private files are ignored and untracked in this checkout.'
    );
  return names.map((name) => fileAt(folder, name).path);
}

export async function checkPreviewFiles(tree: Worktree, files: string[]) {
  const paths = [...new Set(files.filter((f) => !examplePath(f)))];
  for (const name of paths) destination(tree, name);
  const unsafe = await unignoredPreviewFile(tree, paths);
  if (unsafe)
    throw new PreviewFileError(
      'Git could not verify that ' +
        unsafe +
        ' is ignored and untracked. Check this branch’s .gitignore or deselect the file. No private files were linked.'
    );
}

export function linkPreviewFiles(tree: Worktree, files: string[]) {
  const held: Lease[] = [];
  const copies: string[] = [];
  const release = () => {
    for (const lease of held.splice(0)) {
      if (--lease.count) continue;
      leases.delete(join(tree.folder, lease.entry.name));
      clean(lease.entry, lease.record);
    }
  };
  try {
    for (const name of files.filter((f) => !examplePath(f))) {
      const path = destination(tree, name);
      if (tree.copied?.includes(name)) {
        // A reviewed worktree copy belongs to this checkout and lives past the preview.
        copies.push(fileAt(tree.folder, name).path);
        continue;
      }
      let source: string;
      try {
        source = fileAt(tree.source, name).path;
      } catch {
        throw new PreviewFileError(
          'Cannot use ' +
            name +
            ' in the original checkout. Check that it is a regular private file, then refresh Folder Settings.'
        );
      }
      let lease = leases.get(path);
      if (lease) {
        if (lease.entry.tree.source !== tree.source || !ours(lease.entry, path))
          throw new PreviewFileError(
            'A managed link changed. Stop the other service and review ' + name + '.'
          );
      } else {
        if (lstatSync(path, { throwIfNoEntry: false }))
          throw new PreviewFileError(
            'The worktree already contains ' +
              name +
              '. It was left untouched. Use a fresh worktree or deselect that file.'
          );
        mkdirSync(ledger(), { recursive: true, mode: 0o700 });
        const record = join(ledger(), randomUUID() + '.json');
        symlinkSync(source, path);
        const st = lstatSync(path);
        const entry = { tree, name, inode: st.ino, created: st.birthtimeMs };
        try {
          if (!ours(entry, path)) throw new Error();
          writeFileSync(record, JSON.stringify(entry), { flag: 'wx', mode: 0o600 });
        } catch {
          if (ours(entry, path)) unlinkSync(path);
          throw new PreviewFileError(
            'Could not register the temporary link for ' + name + '. Check worktree access.'
          );
        }
        lease = { entry, record, count: 0 };
        leases.set(path, lease);
      }
      lease.count++;
      held.push(lease);
    }
    return {
      files: [
        ...copies,
        ...held.flatMap(({ entry }) => [
          join(tree.source, entry.name),
          join(tree.folder, entry.name)
        ])
      ],
      release
    };
  } catch (e) {
    release();
    throw e;
  }
}
