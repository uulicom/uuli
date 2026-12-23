// The home Trash from the freedesktop.org Trash specification. An info
// record reserves a name before anything moves. Only a single atomic rename
// is allowed. No copy/delete fallback, including on another volume.
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync
} from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { dayOf } from '@uuli/contract';
import { dataDir } from '../dirs.ts';
import { isSandboxed } from '../sandbox.ts';
import { runAction } from './run.ts';

type Rename = (dir: number, from: string, other: number, to: string, flags: number) => number;
let rename: Promise<Rename> | undefined;

async function loadRename() {
  // glibc since 2.28. Resolving on first use keeps the native binding off
  // other platforms. AT_FDCWD = -100, RENAME_NOREPLACE = 1.
  rename ??= import('koffi').then(({ default: k }) =>
    k.load('libc.so.6').func('int renameat2(int, const char *, int, const char *, unsigned int)')
  );
  return rename;
}

function moveExclusive(move: Rename, from: string, to: string) {
  if (from.includes('\0') || to.includes('\0') || move(-100, from, -100, to, 1) !== 0)
    throw Error('The file could not be moved without replacing another item.');
}

export function linuxTrashDir() {
  if (isSandboxed()) {
    if (!process.env.UULI_HOME) throw Error('No throwaway Trash.');
    return join(process.env.UULI_HOME, 'Trash');
  }
  return dataDir('Trash');
}

function checkedDirectory(dir: string, create: boolean) {
  if (!isAbsolute(dir) || resolve(dir) !== dir) throw Error('Invalid Trash folder.');
  if (create) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(dir);
  if (
    !st.isDirectory() ||
    st.uid !== process.getuid?.() ||
    st.mode & 0o022 ||
    realpathSync(dir) !== dir
  )
    throw Error('Unsafe Trash folder.');
}

function folders(base: string, create: boolean) {
  const files = join(base, 'files'),
    info = join(base, 'info');
  for (const dir of [base, files, info]) checkedDirectory(dir, create);
  return { files, info };
}

// DeletionDate is local wall time without a time zone. Escape path bytes,
// including a literal percent, a newline or a space, leaving slashes intact.
function record(path: string) {
  const at = new Date();
  const time = [at.getHours(), at.getMinutes(), at.getSeconds()]
    .map((x) => String(x).padStart(2, '0'))
    .join(':');
  const local = dayOf(at) + 'T' + time;
  return (
    '[Trash Info]\nPath=' +
    path.split('/').map(encodeURIComponent).join('/') +
    '\nDeletionDate=' +
    local +
    '\n'
  );
}

function trashOne(move: Rename, path: string, base: string, files: string, info: string) {
  if (
    !isAbsolute(path) ||
    realpathSync(path) !== path ||
    path === base ||
    path.startsWith(base + sep) ||
    base.startsWith(path + sep)
  )
    return null;
  const st = lstatSync(path);
  if ((!st.isFile() && !st.isDirectory()) || st.dev !== lstatSync(files).dev) return null;
  const name = basename(path);
  // Leave room for the .trashinfo suffix on a NAME_MAX=255 file system.
  // A collision gets a fresh name, never another item's info or contents.
  for (let i = 0; i < 4; i++) {
    const entry = i === 0 && Buffer.byteLength(name) <= 245 ? name : 'uuli-' + randomUUID();
    const metadata = join(info, entry + '.trashinfo');
    const dest = join(files, entry);
    let fd;
    try {
      fd = openSync(metadata, 'wx', 0o600);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw e;
    }
    try {
      try {
        writeFileSync(fd, record(path));
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      const current = lstatSync(path);
      if (current.dev !== st.dev || current.ino !== st.ino) throw Error('Item changed.');
      moveExclusive(move, path, dest);
      return dest;
    } catch (cause) {
      unlinkSync(metadata);
      throw cause;
    }
  }
  return null;
}

export async function trashFiles(paths: string[], root?: string) {
  const moved: (string | null)[] = [];
  try {
    const base = root ?? linuxTrashDir();
    const { files, info } = folders(base, true);
    const move = await loadRename();
    for (const path of paths) {
      try {
        moved.push(trashOne(move, path, base, files, info));
      } catch {
        moved.push(null);
      }
    }
  } catch {
    return paths.map(() => null);
  }
  return moved;
}

export async function restore(trashed: string, original: string, base = linuxTrashDir()) {
  const move = await loadRename();
  const { files, info } = folders(base, false);
  if (
    dirname(trashed) !== files ||
    !isAbsolute(original) ||
    resolve(original) !== original ||
    realpathSync(dirname(original)) !== dirname(original) ||
    !lstatSync(trashed).isFile()
  )
    throw Error('Invalid Trash item.');
  const metadata = join(info, basename(trashed) + '.trashinfo');
  const fd = openSync(metadata, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.uid !== process.getuid?.() || st.size > 64 * 1024)
      throw Error('Invalid Trash record.');
    const row = readFileSync(fd, 'utf8');
    const from = /^\[Trash Info\]\nPath=([^\n]+)\n/.exec(row)?.[1];
    if (!from || decodeURIComponent(from) !== original)
      throw Error('Trash record no longer matches.');
  } finally {
    closeSync(fd);
  }
  moveExclusive(move, trashed, original);
  // Once the item is back a stale info record must not cause a second undo.
  try {
    unlinkSync(metadata);
  } catch {
    /* left for the desktop to clean up */
  }
}

export function lockedFiles(paths: string[]) {
  return new Set(
    paths.filter((p) => {
      try {
        const st = lstatSync(p);
        return !st.isFile() || !(st.mode & 0o222);
      } catch {
        return true;
      }
    })
  );
}

export async function filesInUse(paths: string[], run = runAction) {
  const held = new Set<string>();
  for (let i = 0; i < paths.length; i += 128) {
    const batch = paths.slice(i, i + 128);
    // lsof status 1 includes "no matching open file". Compare device and
    // inode instead of a printed path, which lsof may escape or abbreviate.
    const r = await run('/usr/bin/lsof', ['-nP', '-F0Di', '--', ...batch], {
      timeoutMs: 5000,
      maxBuffer: 8 * 1024 * 1024
    });
    if (r.timedOut || (r.code !== 0 && r.code !== 1) || r.stderr.trim()) {
      for (const path of batch) held.add(path);
      continue;
    }
    const open = new Set<string>();
    for (const row of r.stdout.split('\n')) {
      const dev = /(?:^|\0)D(0x[\da-f]+)\0/i.exec(row)?.[1];
      const ino = /(?:^|\0)i(\d+)\0/.exec(row)?.[1];
      if (dev && ino) open.add(BigInt(dev) + ':' + ino);
    }
    for (const path of batch) {
      try {
        const st = lstatSync(path, { bigint: true });
        if ((r.stdout && !open.size) || open.has(st.dev + ':' + st.ino)) held.add(path);
      } catch {
        held.add(path);
      }
    }
  }
  return held;
}
