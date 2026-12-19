import { constants, rmSync } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, realpath, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { providerTemp } from './provider-temp.ts';

const ids = ['codex', 'codex-code-mode-host'] as const;
type Verify = (id: (typeof ids)[number], file: string) => Promise<void>;

async function installed(source: string) {
  const files = [source, join(dirname(source), ids[1])];
  const stamps = await Promise.all(
    files.map(async (file) => {
      const info = await stat(file, { bigint: true });
      if (!info.isFile()) throw Error('Expected a Codex executable.');
      return [file, info.dev, info.ino, info.ctimeNs, info.mtimeNs, info.size].join(':');
    })
  );
  return stamps.join('\n');
}

async function identity(dir: string) {
  const entries = await Promise.all(
    [dir, ...ids.map((id) => join(dir, id))].map(async (file, i) => {
      const info = await lstat(file, { bigint: true });
      if (
        info.uid !== BigInt(process.getuid!()) ||
        (i === 0
          ? !info.isDirectory() || (info.mode & 0o777n) !== 0o700n
          : !info.isFile() || info.nlink !== 1n || (info.mode & 0o777n) !== 0o500n)
      )
        throw Error('Invalid private Codex image.');
      return [info.dev, info.ino, info.ctimeNs, info.size].join(':');
    })
  );
  return entries.join('\n');
}

async function prepare(source: string, folder: string) {
  const dir = await realpath(folder);
  for (const id of ids) {
    const file = join(dir, id);
    await copyFile(
      id === 'codex' ? source : join(dirname(source), id),
      file,
      constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE
    );
    await chmod(file, 0o500);
  }
  return { dir, stamp: await identity(dir) };
}

type Pair = {
  key: string;
  folder: string;
  ready: ReturnType<typeof prepare>;
  users: number;
};

// Only share images created by this process. Each launch verifies both signatures again.
export function codexImages(makeFolder = providerTemp) {
  let current: Pair | undefined;
  function discard(pair: Pair) {
    if (pair === current) current = undefined;
    if (!pair.users) {
      try {
        rmSync(pair.folder, { recursive: true, force: true });
      } catch {
        /* Retry on a later start. */
      }
    }
  }
  async function acquire(source: string, cwd: string, verify: Verify) {
    const key = await installed(source);
    let pair: Pair | undefined;
    let images: Awaited<ReturnType<typeof prepare>>;
    let mode: 'fresh' | 'reuse' | 'fallback' = 'reuse';
    function release() {
      if (pair && --pair.users === 0 && pair !== current) discard(pair);
      pair = undefined;
    }
    try {
      if (current?.key !== key) {
        if (current) discard(current);
        const folder = makeFolder();
        current = { key, folder, ready: prepare(source, folder), users: 0 };
        mode = 'fresh';
      }
      pair = current;
      pair.users++;
      images = await pair.ready;
      if ((await identity(images.dir)) !== images.stamp) throw Error('Codex files changed.');
    } catch {
      if (pair) discard(pair);
      release();
      mode = 'fallback';
      const folder = join(cwd, 'signed');
      await mkdir(folder, { mode: 0o700 });
      images = await prepare(source, folder);
    }
    try {
      for (const id of ids) await verify(id, join(images.dir, id));
      if ((await identity(images.dir)) !== images.stamp || (await installed(source)) !== key)
        throw Error('Codex changed during verification.');
      return { file: join(images.dir, 'codex'), mode, release };
    } catch (error) {
      if (pair) discard(pair);
      release();
      throw error;
    }
  }
  return {
    acquire,
    close() {
      if (current) discard(current);
    }
  };
}
