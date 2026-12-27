// Local SHA-1 object and index operations only. No remote, credentials, Git
// filters, external diff drivers, post-checkout hooks or automatic installs.
import git, { type TreeEntry } from 'isomorphic-git';
import { createHash } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  contents,
  folder,
  oidOK,
  requireSafe,
  safeName,
  stat,
  type Entries,
  type Store
} from './git-windows-files.ts';

export async function revision(repo: Store, ref = 'HEAD') {
  const name = safeName(ref.replace(/\^\{commit\}$/, ''));
  const oid = await git.resolveRef({ ...repo.options, ref: name });
  requireSafe(oidOK(oid));
  return (await git.readCommit({ ...repo.options, oid })).oid;
}

export async function filesAt(repo: Store, oid: string, skipUnsupported?: () => void) {
  const files: Entries = new Map();
  let count = 0;
  const visit = async (parent: string, sha: string, depth: number) => {
    requireSafe(depth <= 100 && oidOK(sha));
    const names = new Set<string>();
    for (const entry of (await git.readTree({ ...repo.options, oid: sha })).tree) {
      requireSafe(++count <= 200000 && oidOK(entry.oid) && !entry.path.includes('/'));
      const name = entry.path.toLowerCase();
      requireSafe(!names.has(name));
      names.add(name);
      const file = safeName(parent + entry.path);
      if (entry.type === 'tree') await visit(file + '/', entry.oid, depth + 1);
      else {
        if (skipUnsupported && entry.mode !== '100644' && entry.mode !== '100755') {
          skipUnsupported();
          continue;
        }
        requireSafe(entry.mode === '100644' || entry.mode === '100755');
        files.set(file, { oid: entry.oid, mode: entry.mode });
      }
    }
  };
  await visit('', oid, 0);
  return files;
}

export async function blob(repo: Store, oid: string) {
  requireSafe(oidOK(oid));
  const bytes = Buffer.from((await git.readBlob({ ...repo.options, oid })).blob);
  requireSafe(bytes.length <= 64 * 1024 * 1024 && blobId(bytes) === oid);
  return bytes;
}
const blobId = (bytes: Buffer) =>
  createHash('sha1')
    .update('blob ' + bytes.length + '\0')
    .update(bytes)
    .digest('hex');

export async function ignored(repo: Store, path: string) {
  safeName(path.replace(/\/$/, ''));
  return git.isIgnored({ ...repo.options, filepath: path });
}

// Include ignored files on cleanup reviews, and compare against the index
// separately from HEAD. A staged file must never be considered disposable.
export async function changes(repo: Store, includeIgnored = false) {
  const index = await repo.index();
  const head = await filesAt(repo, await revision(repo));
  if (head.size && !index.size) await stat(join(repo.reg, 'index'));
  const trackedDirs = new Set<string>();
  for (const name of index.keys()) {
    for (let pos = name.indexOf('/'); pos >= 0; pos = name.indexOf('/', pos + 1))
      trackedDirs.add(name.slice(0, pos));
  }
  const rows: string[] = [];
  const seen = new Set<string>();
  let count = 0;
  const scan = async (parent: string, depth: number) => {
    requireSafe(depth <= 100);
    const dir = await folder(join(repo.cwd, parent.slice(0, -1)));
    for (const name of await readdir(dir)) {
      if (!parent && name === '.git') continue;
      requireSafe(++count <= 200000);
      const file = safeName(parent + name);
      const path = join(repo.cwd, file);
      const info = await stat(path);
      const entry = index.get(file);
      if (
        !entry &&
        !trackedDirs.has(file) &&
        (await ignored(repo, file + (info.isDirectory() ? '/' : '')))
      ) {
        if (includeIgnored) rows.push('!! ' + file + (info.isDirectory() ? '/' : ''));
        continue;
      }
      if (info.isDirectory()) {
        await scan(file + '/', depth + 1);
        continue;
      }
      if (!entry) {
        rows.push('?? ' + file);
        continue;
      }
      const expected = head.get(file);
      const staged = !expected
        ? 'A'
        : expected.mode !== entry.mode || expected.oid !== entry.oid
          ? 'M'
          : ' ';
      const edited = blobId(await contents(path)) !== entry.oid ? 'M' : ' ';
      if (staged !== ' ' || edited !== ' ') rows.push(staged + edited + ' ' + file);
      seen.add(file);
    }
  };
  await scan('', 0);
  for (const [file, entry] of index) {
    if (seen.has(file)) continue;
    const expected = head.get(file);
    rows.push(
      (!expected ? 'A' : expected.oid !== entry.oid || expected.mode !== entry.mode ? 'M' : ' ') +
        'D ' +
        file
    );
  }
  for (const file of head.keys()) if (!index.has(file)) rows.push('D  ' + file);
  return rows;
}

export async function writeTree(repo: Store, files: Entries) {
  const dirs = new Map<string, TreeEntry[]>([['', []]]);
  for (const [file, entry] of files) {
    const parts = file.split('/');
    const path = parts.pop()!;
    let dir = '';
    for (const part of parts) {
      dir += part + '/';
      if (!dirs.has(dir)) dirs.set(dir, []);
    }
    dirs.get(dir)!.push({ ...entry, type: 'blob', path });
  }
  for (const [dir, tree] of [...dirs].reverse()) {
    const oid = await git.writeTree({ ...repo.options, tree });
    if (!dir) return oid;
    const path = dir.slice(0, -1).split('/').pop()!;
    dirs.get(dir.slice(0, -path.length - 1))!.push({ mode: '040000', path, oid, type: 'tree' });
  }
  throw Error('Invalid index');
}

export async function snapshot(repo: Store, args: string[], scratch: string) {
  if (args.join(' ') === 'config --name-only --list -z') return '';
  if (
    args.join(' ') === 'ls-files --modified --deleted --others --exclude-standard --deduplicate -z'
  ) {
    return (await changes(repo))
      .filter((row) => row[1] !== ' ')
      .map((row) => row.slice(3) + '\0')
      .join('');
  }
  if (args.join(' ') === 'write-tree') return (await writeTree(repo, await repo.index())) + '\n';
  const list = join(scratch, 'paths');
  requireSafe(
    args.length === 4 &&
      args[0] === 'add' &&
      args[1] === '-A' &&
      args[2] === '--pathspec-from-file=' + list &&
      args[3] === '--pathspec-file-nul'
  );
  const paths = (await contents(list, 4 * 1024 * 1024)).toString().split('\0').filter(Boolean);
  await repo.index(async (files) => {
    for (const name of paths) {
      const file = safeName(name);
      let blob: Buffer;
      try {
        blob = await contents(join(repo.cwd, file));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
        files.delete(file);
        continue;
      }
      const oid = await git.writeBlob({ ...repo.options, blob });
      files.set(file, { oid, mode: files.get(file)?.mode ?? '100644' });
    }
  });
  return '';
}
