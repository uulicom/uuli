// Only the allowlisted public models may enter the shared PR cache. The English
// runtime archive also contains Uuli's moments model, so never cache its root.
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { modelStore, runtimePacks } from '../src/runtime.ts';

const folders = {
  english: 'Xenova/bge-small-en-v1.5',
  search: 'Xenova/multilingual-e5-small',
  dictation: 'onnx-community/whisper-base.en'
} as const;

async function mirror(root: string, output: string) {
  const view = join(root, 'view');
  const store = modelStore(join(root, 'cache'), view, (_, receive) => receive());
  for (const key of Object.keys(folders) as (keyof typeof folders)[]) {
    await store.ensure(key);
    for (const { path } of runtimePacks[key].files) {
      if (!path.startsWith(folders[key] + '/')) continue;
      const dest = join(output, path);
      await mkdir(dirname(dest), { recursive: true });
      await copyFile(join(view, path), dest);
    }
  }
}

// Use separate processes so outstanding Transformers downloads cannot write
// into the fallback. Run the same smoke checks again with remote loading off.
function loadModels(folder: string, offline: boolean) {
  execFileSync(
    process.execPath,
    [
      join(import.meta.dirname, 'fetch-models.mjs'),
      '--staging',
      folder,
      ...(offline ? ['--offline'] : [])
    ],
    { stdio: 'inherit', timeout: 180000 }
  );
}

export async function prepareCache(assets: string, load = loadModels, fallback = mirror) {
  const root = await mkdtemp(join(dirname(assets), '.public-models-'));
  try {
    let folder = join(root, 'primary');
    try {
      load(folder, false);
    } catch {
      console.warn('Public model setup failed. Checking pinned packs from models.uuli.com.');
      folder = join(root, 'mirror');
      await fallback(root, folder);
      load(folder, true);
    }
    await rename(folder, assets);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

if (import.meta.main) await prepareCache(join(import.meta.dirname, '../assets'));
