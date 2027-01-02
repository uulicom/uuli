// Git sees two virtual roots. File content from the worktree is read only by
// explicit Uuli operations. Never expose the host fs or local Git configuration.
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import {
  copyFile,
  link,
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rename,
  rm,
  unlink,
  writeFile
} from 'node:fs/promises';
import { registrationName } from './worktree-indexing.ts';
import { cloudOnly } from '../cloud.ts';
import { os } from '../os.ts';
export { WorktreeIssue } from './worktree-issue.ts';
import type { WindowsTree } from './git-windows.ts';
import { FileSystem } from 'isomorphic-git/models';
import { GitIndexManager } from 'isomorphic-git/managers';

export function requireSafe(value: unknown): asserts value {
  if (!value) throw Error('Unsupported Git checkout');
}
export const errorCode = (e: unknown) => (e as NodeJS.ErrnoException)?.code;
export async function absent(path: string) {
  try {
    await lstat(path);
    return false;
  } catch (e) {
    if (['ENOENT', 'ENOTDIR'].includes(errorCode(e) ?? '')) return true;
    throw e;
  }
}
export const forward = (path: string) => path.split(sep).join('/');
export const oidOK = (sha: string) => /^[0-9a-f]{40}$/.test(sha);

function component(name: string) {
  return (
    !!name &&
    !/[\x00-\x1f<>:"\\|?*\ufffd]|[ .]$/.test(name) &&
    !/^(?:\.git|git~\d+|(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\..*)?)$/i.test(name)
  );
}
export function safeName(name: string) {
  requireSafe(name.length < 4096 && name.split('/').every(component));
  return name;
}

export async function folder(path: string) {
  requireSafe(resolve(path) === path && (os !== 'win32' || /^[a-z]:\\/i.test(path)));
  requireSafe((await lstat(path)).isDirectory() && (await realpath(path)) === path);
  return path;
}

export async function directories(root: string, name: string) {
  let path = await folder(root);
  for (const part of safeName(name).split('/')) {
    path = join(path, part);
    try {
      await mkdir(path);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    await folder(path);
  }
  return path;
}

export async function stat(path: string) {
  const info = await lstat(path);
  requireSafe(
    (info.isDirectory() || (info.isFile() && info.nlink === 1)) && (await realpath(path)) === path
  );
  return info;
}

export async function contents(path: string, max = 64 * 1024 * 1024) {
  const info = await stat(path);
  requireSafe(info.isFile() && info.size <= max && !(await cloudOnly([path])).size);
  const handle = await open(path, 'r');
  try {
    const actual = await handle.stat();
    requireSafe(info.dev === actual.dev && info.ino === actual.ino && actual.size === info.size);
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

// Index v4 path compression, assume-valid, sparse and split indexes can conceal
// files from a simple index walk. Refuse them before any review. Conflict stages
// are returned only to callers that handle them.
export type IndexRow = Entry & { path: string; stage: number };
export function indexRows(data: Buffer, unmerged = false) {
  requireSafe(data.length >= 32 && data.toString('ascii', 0, 4) === 'DIRC');
  const version = data.readUInt32BE(4),
    count = data.readUInt32BE(8);
  requireSafe((version === 2 || version === 3) && count <= 200000);
  const rows: IndexRow[] = [];
  let offset = 12;
  const end = data.length - 20;
  for (let i = 0; i < count; i++) {
    const flags = data.readUInt16BE(offset + 60);
    requireSafe((flags & (unmerged ? 0xc000 : 0xf000)) === 0);
    const stop = data.indexOf(0, offset + 62);
    requireSafe(stop > offset + 62 && stop < end);
    rows.push({
      path: data.toString('utf8', offset + 62, stop),
      mode: data.readUInt32BE(offset + 24).toString(8),
      oid: data.toString('hex', offset + 40, offset + 60),
      stage: (flags >> 12) & 3
    });
    offset += Math.ceil((stop + 1 - offset) / 8) * 8;
  }
  while (offset < end) {
    // Git defines extensions starting with uppercase as optional.
    requireSafe(data[offset] >= 65 && data[offset] <= 90);
    offset += 8 + data.readUInt32BE(offset + 4);
  }
  requireSafe(offset === end);
  return rows;
}

// Zero file stats make Git compare contents instead of trusting a timestamp.
export function indexBytes(rows: IndexRow[]) {
  const sorted = rows
    .map((row) => ({ ...row, name: Buffer.from(row.path) }))
    .sort((a, b) => Buffer.compare(a.name, b.name) || a.stage - b.stage);
  const header = Buffer.alloc(12);
  header.write('DIRC');
  header.writeUInt32BE(2, 4);
  header.writeUInt32BE(sorted.length, 8);
  const parts = [header];
  for (const { name, mode, oid, stage } of sorted) {
    const entry = Buffer.alloc(Math.ceil((62 + name.length + 1) / 8) * 8);
    entry.writeUInt32BE(parseInt(mode, 8), 24);
    entry.write(oid, 40, 'hex');
    entry.writeUInt16BE((stage << 12) | Math.min(name.length, 0xfff), 60);
    name.copy(entry, 62);
    parts.push(entry);
  }
  const body = Buffer.concat(parts);
  return Buffer.concat([body, createHash('sha1').update(body).digest()]);
}

export async function fresh(path: string, data: string | Uint8Array) {
  await folder(dirname(path));
  await writeFile(path, data, { flag: 'wx' });
}

// Give a finished file its real name without replacing anything already there.
// Answers whether it is still the same file, and not a copy.
export async function place(from: string, to: string) {
  let linked = true;
  try {
    await link(from, to);
  } catch (e) {
    // FAT and exFAT have no hard links. Windows can report that as EISDIR.
    if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EISDIR'].includes(errorCode(e) ?? ''))
      throw e;
    await copyFile(from, to, constants.COPYFILE_EXCL);
    linked = false;
  }
  await unlink(from);
  return linked;
}
export async function registered(tree: WindowsTree, cwd: string, removed = false) {
  const marker = join(cwd, '.git');
  const { common } = tree;
  requireSafe(basename(common) === '.git');
  await folder(common);
  if (marker === common) return common;
  const reg = join(common, 'worktrees', safeName(registrationName(basename(cwd))));
  await folder(reg);
  const line = async (path: string) =>
    (await contents(path, 8192)).toString().trimEnd().replaceAll('\\', '/');
  requireSafe(
    (removed || (await line(marker)) === 'gitdir: ' + forward(reg)) &&
      (await line(join(reg, 'commondir'))) === '../..' &&
      (await line(join(reg, 'gitdir'))) === forward(marker)
  );
  return reg;
}

const missing = () => {
  throw Object.assign(Error('No such entry'), { code: 'ENOENT' });
};
const deny = async () => {
  throw Error('Git operation denied');
};
const object = /^meta\/objects\/[a-f0-9]{2}\/[a-f0-9]{38}$/;
export type Entry = { oid: string; mode: string };
export type Entries = Map<string, Entry>;

export function store(
  common: string,
  cwd: string,
  reg: string,
  scratch?: string,
  creating = false,
  objectsOnly = false
) {
  const indexFile = join(scratch ?? reg, 'index');
  const pathOf = (name: string) => {
    if (name === 'meta/index') return indexFile;
    if (name === 'meta/HEAD') return join(reg, 'HEAD');
    if (name.startsWith('work/') && name.endsWith('/.gitignore'))
      return join(cwd, safeName(name.slice(5)));
    if (
      /^meta\/(?:objects|refs)(?:\/|$)/.test(name) ||
      name === 'meta/packed-refs' ||
      name === 'meta/info/exclude'
    )
      return join(common, safeName(name.slice(5)));
    return missing();
  };
  const inspect = async (name: string) => stat(pathOf(name));
  const fs = {
    promises: {
      readFile: async (name: string, opts?: string | { encoding?: BufferEncoding }) => {
        const path = pathOf(name);
        const data = await contents(
          path,
          name.startsWith('meta/objects/pack/') ? 512 * 1024 * 1024 : undefined
        );
        if (name === 'meta/index') indexRows(data);
        const encoding = typeof opts === 'string' ? (opts as BufferEncoding) : opts?.encoding;
        return encoding ? data.toString(encoding) : data;
      },
      stat: inspect,
      lstat: inspect,
      readdir: async (name: string) => readdir(await folder(pathOf(name))),
      readlink: deny,
      symlink: deny,
      rmdir: deny,
      unlink: deny,
      mkdir: async (name: string) => {
        requireSafe((objectsOnly || scratch) && /^meta\/objects\/[a-f0-9]{2}$/.test(name));
        await directories(common, name.slice(5));
      },
      writeFile: async (name: string, data: Uint8Array) => {
        if (name === 'meta/index' && (creating || scratch)) {
          if (creating) return fresh(indexFile, data);
          await folder(scratch!);
          // Only the private scratch copy can be replaced. Never open an
          // existing path for writing or patch the actual checkout index.
          await fresh(indexFile + '.lock', data);
          return rename(indexFile + '.lock', indexFile);
        }
        requireSafe((objectsOnly || scratch) && object.test(name));
        const destination = pathOf(name);
        await directories(common, name.slice(5, name.lastIndexOf('/')));
        // Two handoffs may save identical files at once. The name is the content,
        // so either complete copy will do. A stop here never leaves half an object,
        // and Git clears abandoned tmp_obj files.
        if (!(await absent(destination))) return;
        const draft = join(common, 'objects', 'tmp_obj_uuli_' + randomUUID());
        try {
          await fresh(draft, data);
          await rename(draft, destination);
        } catch (e) {
          if (await absent(destination)) throw e;
        } finally {
          await rm(draft, { force: true });
        }
      }
    }
  };
  const options = { fs, dir: 'work', gitdir: 'meta', cache: {} };
  const index = async (change?: (files: Entries) => Promise<void>) => {
    const files: Entries = new Map();
    await GitIndexManager.acquire(
      { ...options, fs: new FileSystem(fs), allowUnmerged: false },
      async (idx) => {
        for (const entry of idx.entries) {
          requireSafe(!entry.flags.skipWorktree && !entry.flags.intentToAdd && oidOK(entry.oid));
          const mode = entry.mode.toString(8);
          requireSafe(mode === '100644' || mode === '100755');
          files.set(safeName(entry.path), { mode, oid: entry.oid });
        }
        if (change) {
          await change(files);
          idx.clear();
          for (const [filepath, { oid, mode }] of files)
            idx.insert({
              filepath,
              oid,
              stats: {
                mode: parseInt(mode, 8),
                size: 0,
                mtimeMs: 0,
                ctimeMs: 0,
                dev: 0,
                ino: 0,
                uid: 0,
                gid: 0
              }
            });
        }
      }
    );
    return files;
  };
  // A paused merge keeps each side of a conflict in stages 1 (base), 2 (this
  // branch) and 3 (the incoming branch).
  const staged = async () => {
    const files: Entries = new Map();
    const unmerged = new Map<string, (Entry | undefined)[]>();
    if (await absent(indexFile)) return { files, unmerged };
    for (const { path, mode, oid, stage } of indexRows(await contents(indexFile), true)) {
      requireSafe((mode === '100644' || mode === '100755') && oidOK(oid));
      const file = safeName(path);
      if (!stage) files.set(file, { mode, oid });
      else {
        const sides = unmerged.get(file) ?? [];
        sides[stage] = { mode, oid };
        unmerged.set(file, sides);
      }
    }
    return { files, unmerged };
  };
  return { options, index, staged, cwd, common, reg };
}
export type Store = ReturnType<typeof store>;
