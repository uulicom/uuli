import {
  lstatSync,
  readdirSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { uuliHome } from '@uuli/memory';

// Render in scratch space. A crop begun before deletion must never refill the cache.
let generation = 0;
export const previewGeneration = () => generation;
const folder = () => join(uuliHome(), 'faces');
const preview = /^[0-9a-f-]{36}-key\.jpg$/i;
function files() {
  const dir = folder();
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return [];
  return readdirSync(dir).filter((name) => preview.test(name));
}

export function hasPreviews() {
  try {
    return files().length > 0;
  } catch {
    return true;
  }
}

export function clearFacePreviews() {
  generation++;
  const dir = folder();
  for (const name of files()) unlinkSync(join(dir, name));
}

export function cachedPreview(id: string) {
  const dir = folder();
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return null;
  const name = id + '-key.jpg';
  const path = join(dir, name);
  if (!preview.test(name) || !lstatSync(path, { throwIfNoEntry: false })?.isFile()) return null;
  return readFileSync(path);
}

export function keepPreview(id: string, bytes: Buffer, started: number) {
  if (started !== generation || !preview.test(id + '-key.jpg')) return false;
  const dir = folder();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!lstatSync(dir).isDirectory()) return false;
  try {
    writeFileSync(join(dir, id + '-key.jpg'), bytes, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  return true;
}
