// Verify the public downloads against the reviewed copy included in both signed apps.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { sha256 } from './shipping.ts';

const origin = 'https://models.uuli.com/';
const remote = 'manifest-v1.json';
type File = { path: string; bytes: number; sha256: string };
type Pack = File & { files: File[] };
export type Manifest = { format: number; baseUrl: string; packs: Record<string, Pack> };
export const pinned: Manifest = JSON.parse(
  readFileSync(new URL('../runtime.json', import.meta.url), 'utf8')
);

const directories: Record<string, string[]> = {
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
export async function checkSources(root: string, m = pinned) {
  validate(m);
  for (const [key, folders] of Object.entries(directories)) {
    const expected = m.packs[key].files.filter(
      (f) => !['NOTICE', 'LICENSE'].includes(f.path) && !f.path.startsWith('licenses/')
    );
    const found: File[] = [];
    for (const folder of folders) {
      const dir = join(root, folder);
      for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
        if (entry.isDirectory()) continue;
        if (!entry.isFile()) throw Error('Unexpected model file type');
        const path = join(entry.parentPath, entry.name);
        found.push({
          path: relative(root, path).split(sep).join('/'),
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
  async function open(path: string) {
    const r = await get(origin + path, {
      redirect: 'error',
      signal: AbortSignal.timeout(150000),
      headers: { 'accept-encoding': 'identity' }
    });
    if (r.status !== 200 || !r.body) throw Error(path + ' returned HTTP ' + r.status);
    return r;
  }
  const published = await open(remote);
  if (!isDeepStrictEqual(await published.json(), m))
    throw Error('Public model manifest differs from runtime.json');
  for (const pack of Object.values(m.packs)) {
    const response = await open(pack.path);
    const hash = createHash('sha256');
    let bytes = 0;
    for await (const chunk of response.body!) {
      bytes += chunk.length;
      if (bytes > pack.bytes) throw Error(pack.path + ' exceeds its pinned size');
      hash.update(chunk);
    }
    if (bytes !== pack.bytes || hash.digest('hex') !== pack.sha256)
      throw Error('Wrong size or SHA-256 for ' + pack.path);
    console.log('Verified', pack.path, bytes);
  }
}

if (import.meta.main) {
  const [mode, path] = process.argv.slice(2);
  if (mode === 'sources' && path) await checkSources(path);
  else if (mode === 'public') await checkPublic();
  else throw Error('Expected sources <assets> or public');
}
