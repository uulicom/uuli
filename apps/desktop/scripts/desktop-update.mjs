// The signing job sees only the six validated package names. The upload job independently
// rechecks every signature and builds the public feed without access to the private key.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { draftAssets } from './desktop-draft.mjs';
import { publicKey, verifyUpdate, sign } from './mac-update.mjs';

function packages(version, build) {
  const names = draftAssets(version, build).slice(0, -1);
  if (names.length !== 6) throw Error('Expected six desktop packages');
  return names;
}

function target(name) {
  if (name.endsWith('.exe'))
    return name.includes('_arm64-setup-') ? 'windows-aarch64-nsis' : 'windows-x86_64-nsis';
  if (name.endsWith('.deb'))
    return name.includes('_arm64-') ? 'linux-aarch64-deb' : 'linux-x86_64-deb';
  if (name.endsWith('.rpm'))
    return name.includes('.aarch64-') ? 'linux-aarch64-rpm' : 'linux-x86_64-rpm';
  throw Error('Unsupported installer');
}

export async function addPlatforms(dir, version, build, signatures, latest, key) {
  if (latest.version !== version || !latest.platforms?.['darwin-aarch64'])
    throw Error('Missing matching Mac release');
  const platforms = { 'darwin-aarch64': latest.platforms['darwin-aarch64'] };
  for (const name of packages(version, build)) {
    const signature = signatures[name];
    if (!signature) throw Error('Missing installer signature for ' + name);
    await verifyUpdate(join(dir, name), version, signature, key);
    const id = target(name);
    if (platforms[id]) throw Error('Repeated installer platform');
    platforms[id] = {
      url: 'https://github.com/uulicom/uuli/releases/download/v' + version + '/' + name,
      signature
    };
  }
  return { version, platforms };
}

if (import.meta.main) {
  const { VERSION: version, DESKTOP_BUILD: build } = process.env;
  const signatures = 'desktop-signatures.json';
  const feed = 'dist/latest.json';
  const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
  const write = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
  if (process.argv[2] === 'sign') {
    const entries = {};
    for (const name of packages(version, build)) entries[name] = sign(join('dist', name), version);
    write(signatures, entries);
  } else if (process.argv[2] === 'verify') {
    write(
      feed,
      await addPlatforms('dist', version, build, read(signatures), read(feed), publicKey())
    );
  } else throw Error('Expected sign or verify');
}
