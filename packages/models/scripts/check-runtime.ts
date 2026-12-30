// Verify the public downloads against the reviewed copy included in both signed apps.
import { modelStore, type ModelPack } from '../src/runtime.ts';
import { tmpdir } from 'node:os';
import { mkdtemp, rm } from 'node:fs/promises';
import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { readManifest, sha256 } from './shipping.ts';
import { dictationFiles } from '../src/dictation-files.ts';
import { checkModelHosts } from '../src/model-files.ts';

const origin = 'https://models.uuli.com/';
const remote = 'manifest-v2.json';
type File = { path: string; bytes: number; sha256: string };
type Pack = File & { files: File[] };
export type Manifest = { format: number; baseUrl: string; packs: Record<string, Pack> };
export const pinned: Manifest = JSON.parse(
  readFileSync(new URL('../runtime.json', import.meta.url), 'utf8')
);

const directories: Record<string, string[]> = {
  decima: ['uuli/decima'],
  search: ['Xenova/multilingual-e5-small'],
  english: ['Xenova/bge-small-en-v1.5', 'uuli/moments'],
  reactions: ['uuli/heads', 'uuli/reactions'],
  voice: ['pocket-tts/model'],
  dictation: ['onnx-community/whisper-base.en']
};

function validate(m: Manifest) {
  if (
    m.format !== 1 ||
    m.baseUrl !== origin ||
    !isDeepStrictEqual(Object.keys(m.packs).sort(), Object.keys(directories).sort())
  )
    throw Error('Unexpected model manifest');
  for (const [key, pack] of Object.entries(m.packs)) {
    if (
      !new RegExp('^' + key + '/v[1-9][0-9]*\\.tar\\.gz$').test(pack.path) ||
      !Number.isSafeInteger(pack.bytes) ||
      pack.bytes <= 0 ||
      !/^[0-9a-f]{64}$/.test(pack.sha256)
    )
      throw Error('Invalid model pin for ' + key);
  }
}

// Check before staging, so this works even after the installer drops the weights.
export async function checkSources(root: string, m = pinned, decima?: string) {
  validate(m);
  for (const [key, folders] of Object.entries(directories)) {
    const expected = m.packs[key].files.filter(
      (f) => !['NOTICE', 'LICENSE'].includes(f.path) && !f.path.startsWith('licenses/')
    );
    const found: File[] = [];
    for (const folder of folders) {
      const dir = key === 'decima' && decima ? decima : join(root, folder);
      for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
        if (entry.isDirectory()) continue;
        if (!entry.isFile()) throw Error('Unexpected model file type');
        const path = join(entry.parentPath, entry.name);
        found.push({
          path: folder + '/' + relative(dir, path).split(sep).join('/'),
          bytes: lstatSync(path).size,
          sha256: await sha256(path)
        });
      }
    }
    const byName = (a: File, b: File) => a.path.localeCompare(b.path);
    if (!found.length || !isDeepStrictEqual(found.sort(byName), expected.sort(byName)))
      throw Error('Publish a new ' + key + ' pack and update runtime.json before releasing');
  }
}

export async function checkPublic(m = pinned, get: typeof fetch = fetch) {
  validate(m);
  const published = await get(origin + remote, {
    redirect: 'error',
    signal: AbortSignal.timeout(30000)
  });
  if (published.status !== 200 || !isDeepStrictEqual(await published.json(), m))
    throw Error('Public model manifest differs from runtime.json');

  // Exercise the same downloader and file checks as a clean Mac, including unpacking.
  const temp = await mkdtemp(join(tmpdir(), 'uuli-pack-check-'));
  try {
    const store = modelStore(
      join(temp, 'cache'),
      join(temp, 'view'),
      (_, receive) => receive(),
      get,
      m.packs as Record<ModelPack, Pack>
    );
    for (const key of Object.keys(m.packs) as ModelPack[]) {
      await store.ensure(key);
      console.log('Verified', m.packs[key].path, store.status(key).bytes);
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [mode, path] = process.argv.slice(2);
  if (mode === 'sources' && path) {
    const { execFileSync } = await import('node:child_process');
    execFileSync(process.execPath, [join(import.meta.dirname, 'prepare-decima.mjs'), '--fetch'], {
      stdio: 'inherit'
    });
    await checkSources(path, pinned, join(import.meta.dirname, '../dev-assets/decima'));
  } else if (mode === 'public') {
    const { dictation } = readManifest();
    if (!dictation) throw Error('Missing default dictation pin');
    await checkModelHosts(dictationFiles[dictation]);
    await checkPublic();
  } else throw Error('Expected sources <assets> or public');
}
