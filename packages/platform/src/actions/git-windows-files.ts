// Git sees two virtual roots. File content from the worktree is read only by
// explicit Uuli operations. Never expose the host fs or local Git configuration.
import { basename, dirname, join, resolve, sep } from 'node:path';
import { lstat, mkdir, open, readdir, realpath, writeFile, rename } from 'node:fs/promises';
import { registrationName } from './worktree-indexing.ts';
import { cloudOnly } from '../cloud.ts';
import { os } from '../os.ts';
import type { WindowsTree } from './git-windows.ts';
import { FileSystem } from 'isomorphic-git/models';
import { GitIndexManager } from 'isomorphic-git/managers';

export function requireSafe(value: unknown): asserts value {
  if (!value) throw Error('Unsupported Git checkout');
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

// Index v4 path compression, conflicts, assume-valid, sparse and split indexes
// can conceal files from a simple index walk. Refuse them before any review.
function checkIndex(data: Buffer) {
  requireSafe(data.length >= 32 && data.toString('ascii', 0, 4) === 'DIRC');
  const version = data.readUInt32BE(4),
    count = data.readUInt32BE(8);
  requireSafe((version === 2 || version === 3) && count <= 200000);
  let offset = 12;
  const end = data.length - 20;
  for (let i = 0; i < count; i++) {
    const flags = data.readUInt16BE(offset + 60);
    requireSafe((flags & 0xf000) === 0);
    const stop = data.indexOf(0, offset + 62);
    requireSafe(stop > offset + 62 && stop < end);
    offset += Math.ceil((stop + 1 - offset) / 8) * 8;
  }
  while (offset < end) {
    // Git defines extensions starting with uppercase as optional.
    requireSafe(data[offset] >= 65 && data[offset] <= 90);
    offset += 8 + data.readUInt32BE(offset + 4);
  }
  requireSafe(offset === end);
}

export async function fresh(path: string, data: string | Uint8Array) {
  await folder(dirname(path));
  await writeFile(path, data, { flag: 'wx' });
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
        if (name === 'meta/index') checkIndex(data);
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
        try {
          await fresh(destination, data);
        } catch (e) {
          // Two handoffs may snapshot identical files concurrently.
          if (
            (e as NodeJS.ErrnoException).code !== 'EEXIST' ||
            !(await contents(destination)).equals(data)
          )
            throw e;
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
  return { options, index, cwd, common, reg };
}
export type Store = ReturnType<typeof store>;
