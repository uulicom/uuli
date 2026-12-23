// The models a release ships: reading shipping.json, and fetching exactly the files it names.
// `npm run fetch-shipping -w @uuli/models` (fetch-release.mjs --shipping) runs it on the release
// runner. Each file is asked for by name and checked against the size and SHA-256 in shipping.json,
// a tracked file, so a release never takes a file nobody reviewed. A voice must also match its own pinned checksum. Node built-ins only.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
/** packages/models/shipping.json */
export const MANIFEST = join(HERE, '..', 'shipping.json');
/** Default for the Mac release. Both Windows architectures use the x64 voice program. */
export const SHIP_TARGET = 'darwin-arm64';
export const WINDOWS_VOICE_TARGET = 'win32-x64';

export interface ShippingAsset {
  name: string;
  bytes: number;
  sha256: string;
  holds: string;
}

export interface ShippingManifest {
  dictation?: string;
  tag: string;
  assets: ShippingAsset[];
  /** Release files a release never fetches. */
  never: string[];
  /** Voice, audio and .safetensors files the app may carry: path under assets, then SHA-256. */
  speechFiles: Record<string, string>;
}

export function readManifest(path: string = MANIFEST): ShippingManifest {
  return JSON.parse(readFileSync(path, 'utf8')) as ShippingManifest;
}

export function sha256(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(path)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')))
      .on('error', reject);
  });
}

/** The file names a release asks for. Throws when the manifest names a file it must not. */
export function shippingNames(m: ShippingManifest): string[] {
  const names = m.assets.map((a) => a.name);
  if (names.length === 0) throw new Error('shipping.json names no files.');
  for (const asset of m.assets) {
    if (m.never.includes(asset.name)) throw new Error(`${asset.name} is on the never list.`);
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(asset.name))
      throw new Error(`${asset.name} is not a plain file name.`);
    if (!/^[0-9a-f]{64}$/.test(asset.sha256))
      throw new Error(`${asset.name} has no SHA-256 in shipping.json.`);
  }
  if (new Set(names).size !== names.length) throw new Error('shipping.json names a file twice.');
  return names;
}

/** A tar's entries that hold a voice or leave the folder they are unpacked into. */
export function badEntries(listing: string): string[] {
  return listing
    .split(/\r?\n/)
    .filter(
      (entry) =>
        /(^|\/)voices(\/|$)/.test(entry) ||
        /voice-testing/i.test(entry) ||
        entry.startsWith('/') ||
        entry.includes('\\') ||
        entry.includes(':') ||
        entry.split('/').includes('..')
    );
}

/**
 * Checks a folder of downloaded files against the manifest: exactly the files named, each with
 * its size and SHA-256, none holding a voice or a path outside its folder. Throws on the first
 * problem, so nothing is unpacked.
 */
export async function checkDownloads(dir: string, m: ShippingManifest): Promise<void> {
  const names = shippingNames(m);
  const got = readdirSync(dir).sort();
  const extra = got.filter((name) => !names.includes(name));
  if (extra.length) throw new Error(`${extra.join(', ')} is not in shipping.json.`);
  const missing = names.filter((name) => !got.includes(name));
  if (missing.length) throw new Error(`${missing.join(', ')} was not downloaded.`);

  for (const asset of m.assets) {
    const file = join(dir, asset.name);
    const size = statSync(file).size;
    if (size !== asset.bytes)
      throw new Error(`${asset.name} is ${size} bytes, not the ${asset.bytes} in shipping.json.`);
    if ((await sha256(file)) !== asset.sha256)
      throw new Error(`${asset.name} does not match its SHA-256 in shipping.json.`);
    const listing = execFileSync('tar', ['-tf', file], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024
    });
    const voice = 'pocket-tts/voices/uuli.safetensors';
    if (
      /^uuli-voice-[a-f0-9]{8}\.tar$/.test(asset.name) &&
      m.speechFiles[voice] &&
      (listing === voice + '\n' || listing === voice + '\r\n')
    ) {
      const bytes = execFileSync('tar', ['-xOf', file, voice], { maxBuffer: 32 * 1024 * 1024 });
      if (createHash('sha256').update(bytes).digest('hex') !== m.speechFiles[voice])
        throw new Error('Unexpected Pocket TTS voice.');
      continue;
    }
    const bad = badEntries(listing);
    if (bad.length)
      throw new Error(`${asset.name} holds a voice or a path outside its folder: ${bad[0]}`);
  }
}

/** Downloads the named files of a models release into a folder. */
export type Download = (tag: string, names: string[], into: string) => void | Promise<void>;

/**
 * Fetches the shipping models into `assets`, which must be empty or absent, so a release never
 * mixes with a developer's own models. Writes RELEASE.json: the tag
 * and the files, which the bundle check reads.
 */
export async function fetchShipping(options: {
  manifest: ShippingManifest;
  assets: string;
  download: Download;
  target?: typeof SHIP_TARGET | typeof WINDOWS_VOICE_TARGET;
  log?: (line: string) => void;
}): Promise<void> {
  const { manifest: m, assets, download, target = SHIP_TARGET, log = () => {} } = options;
  const names = shippingNames(m);
  if (existsSync(assets) && readdirSync(assets).length > 0)
    throw new Error(`${assets} already holds files. A release fetches into an empty folder.`);

  const work = mkdtempSync(join(tmpdir(), 'uuli-shipping-models-'));
  try {
    try {
      log(`Downloading ${names.join(', ')} of ${m.tag}...`);
      await download(m.tag, names, work);
      log('Checking each file...');
      await checkDownloads(work, m);
    } catch (e) {
      throw new Error(`${(e as Error).message} Nothing was unpacked.`);
    }

    mkdirSync(assets, { recursive: true });
    for (const name of names) {
      log(`  unpacking ${name}`);
      execFileSync('tar', ['-xf', join(work, name), '-C', assets], { stdio: 'inherit' });
    }
    const tts = join(assets, 'pocket-tts');
    for (const name of existsSync(tts) ? readdirSync(tts) : []) {
      if (/^(darwin|linux|win32)-/.test(name) && name !== target) {
        log(`  leaving out pocket-tts/${name}`);
        rmSync(join(tts, name), { recursive: true, force: true });
      }
    }
    writeFileSync(
      join(assets, 'RELEASE.json'),
      JSON.stringify({ tag: m.tag, files: names, at: new Date().toISOString() }, null, 2) + '\n'
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
