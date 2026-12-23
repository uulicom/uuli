// The signed app supplies every URL, file name and digest. The CDN supplies only bytes.
import { createHash } from 'node:crypto';
import {
  constants,
  createReadStream,
  mkdtempSync,
  rmSync,
  existsSync,
  readFileSync
} from 'node:fs';
import { mkdir, mkdtemp, rename, rm, lstat, open, symlink, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { execFile } from 'node:child_process';

export type ModelPack = 'search' | 'english' | 'reactions' | 'dictation' | 'voice' | 'decima';
type Pin = { path: string; bytes: number; sha256: string };
export type Pack = Pin & { files: Pin[] };
type Transfer = (url: string, receive: () => Promise<void>) => Promise<void>;
export const runtimePacks: Record<ModelPack, Pack> = JSON.parse(
  readFileSync(new URL('../runtime.json', import.meta.url), 'utf8')
).packs;

export function bundledAssets() {
  const resources = process.env.UULI_RESOURCES;
  const root = resources && join(resources, 'server/packages/models/assets');
  return root && existsSync(root) ? root : join(import.meta.dirname, '..', 'assets');
}

export function usesPacks() {
  return (
    process.env.UULI_APP === '1' &&
    !!process.env.UULI_RESOURCES &&
    !process.env.NODE_TEST_CONTEXT &&
    existsSync(join(bundledAssets(), 'runtime-packs'))
  );
}

async function matches(file: string, pin: Pin) {
  const stat = await lstat(file).catch(() => null);
  if (!stat?.isFile() || stat.size !== pin.bytes) return false;
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex') === pin.sha256;
}

async function verified(root: string, pack: Pack) {
  if (!(await lstat(root).catch(() => null))?.isDirectory()) return false;
  const files = await readdir(root, { recursive: true, withFileTypes: true });
  if (
    files.some((f) => !f.isDirectory() && !f.isFile()) ||
    files.filter((f) => f.isFile()).length !== pack.files.length
  )
    return false;
  for (const file of pack.files) if (!(await matches(join(root, file.path), file))) return false;
  return true;
}

// A short transfer remains resumable. A complete but corrupt one must start over.
async function download(
  part: string,
  pack: Pack,
  transfer: Transfer,
  get: typeof fetch,
  progress: (n: number) => void
) {
  const prior = await lstat(part).catch(() => null);
  if (prior && !prior.isFile()) throw Error('Invalid model download destination');
  let offset = prior?.size ?? 0;
  if (offset >= pack.bytes) {
    if (await matches(part, pack)) return;
    await rm(part);
    offset = 0;
  }
  progress(offset);
  const url = 'https://models.uuli.com/' + pack.path;
  await transfer(url, async () => {
    const headers: Record<string, string> = { 'accept-encoding': 'identity' };
    if (offset) headers.range = 'bytes=' + offset + '-';
    const response = await get(url, {
      headers,
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(900000)
    });
    if (response.status === 200) offset = 0;
    else if (
      !offset ||
      response.status !== 206 ||
      response.headers.get('content-range') !==
        'bytes ' + offset + '-' + (pack.bytes - 1) + '/' + pack.bytes
    ) {
      await response.body?.cancel();
      throw Error('Model download unavailable');
    }
    if (!response.body) throw Error('Missing model download');
    const file = await open(
      part,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_NOFOLLOW |
        (offset ? constants.O_APPEND : constants.O_TRUNC),
      0o600
    );
    try {
      for await (const chunk of response.body) {
        offset += chunk.length;
        if (offset > pack.bytes) throw Error('Oversized model download');
        await file.writeFile(chunk);
        progress(offset);
      }
    } finally {
      await file.close();
    }
    if (offset !== pack.bytes) throw Error('Interrupted model download');
    if (!(await matches(part, pack))) {
      await rm(part);
      throw Error('Invalid model download');
    }
  });
}

export function modelStore(
  cache: string,
  view: string,
  transfer: Transfer,
  get: typeof fetch = fetch,
  packs = runtimePacks
) {
  const pending = new Map<ModelPack, Promise<void>>();
  const progress = new Map<ModelPack, number>();
  const ready = new Set<ModelPack>();
  async function install(key: ModelPack) {
    const pack = packs[key];
    if (
      !new RegExp('^' + key + '/v[1-9][0-9]*\\.tar\\.gz$').test(pack.path) ||
      !/^[a-f0-9]{64}$/.test(pack.sha256)
    )
      throw Error('Invalid model pin');
    await mkdir(cache, { recursive: true, mode: 0o700 });
    const root = join(cache, pack.sha256);
    if (!(await verified(root, pack))) {
      const part = root + '.part';
      await download(part, pack, transfer, get, (n) => progress.set(key, n));
      const staging = await mkdtemp(join(cache, '.install-'));
      try {
        // Only a complete archive matching the signed digest reaches the system extractor.
        await new Promise<void>((resolve, reject) => {
          execFile(
            process.platform === 'win32'
              ? join(process.env.SystemRoot!, 'System32', 'tar.exe')
              : '/usr/bin/tar',
            ['-xzf', part, '-C', staging],
            { env: {}, timeout: 120000, windowsHide: true },
            (err) => (err ? reject(err) : resolve())
          );
        });
        if (!(await verified(staging, pack))) throw Error('Invalid model files');
        if (!(await verified(root, pack))) {
          await rm(root, { recursive: true, force: true });
          await rename(staging, root);
        }
        await rm(part, { force: true });
      } finally {
        await rm(staging, { recursive: true, force: true });
      }
    }
    // Each running app sees only directories verified against its own pins.
    const folders = new Set(
      pack.files
        .map((f) => f.path.split('/'))
        .filter((parts) => parts.length > 2)
        .map((parts) => parts.slice(0, 2).join('/'))
    );
    for (const folder of folders) {
      const link = join(view, folder);
      await mkdir(dirname(link), { recursive: true });
      await symlink(join(root, folder), link, process.platform === 'win32' ? 'junction' : 'dir');
    }
    ready.add(key);
    progress.set(key, pack.bytes);
  }
  return {
    ensure(key: ModelPack) {
      if (ready.has(key)) return Promise.resolve();
      if (!pending.has(key))
        pending.set(
          key,
          install(key).finally(() => pending.delete(key))
        );
      return pending.get(key)!;
    },
    status(key: ModelPack) {
      return {
        ready: ready.has(key),
        busy: pending.has(key),
        bytes: progress.get(key) ?? 0,
        total: packs[key].bytes
      };
    }
  };
}

let view: string | undefined;
let store: ReturnType<typeof modelStore> | undefined;
export function assetsDir() {
  if (!usesPacks()) return bundledAssets();
  if (!view) {
    const dir = mkdtempSync(join(tmpdir(), 'uuli-models-'));
    process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
    view = dir;
  }
  return view;
}
export async function prepareEmbedding(english: boolean) {
  if (usesPacks()) {
    if (!store) throw Error('Local search is not ready');
    await store.ensure(english ? 'english' : 'search');
  }
}
export function activeStore(home: string, transfer: Transfer) {
  if (!usesPacks()) return;
  return (store ??= modelStore(join(home, 'models'), assetsDir(), transfer));
}
