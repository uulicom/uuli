// Sign only the stapled app. Check the shipped signature independently in the verification job.
import { createHash, verify } from 'node:crypto';
import { createReadStream, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { basename, dirname, join, resolve } from 'node:path';

const read = (path) => readFileSync(path, 'utf8').trim();
export const publicKey = () =>
  JSON.parse(read('apps/desktop/src-tauri/tauri.conf.json')).plugins.updater.pubkey;
const decode = (text) => Buffer.from(text, 'base64');
const decoded = (text) => decode(text).toString('utf8').trim().split('\n');

export function manifest(version, archive, signature) {
  if (
    !/^\d+\.\d+\.\d+(?:-alpha\.[1-9]\d*)?$/.test(version) ||
    !archive.startsWith('Uuli-' + version + '-macOS-arm64-') ||
    !/^Uuli-\d+\.\d+\.\d+(?:-alpha\.[1-9]\d*)?-macOS-arm64-\d+-\d+\.app\.tar\.gz$/.test(archive)
  )
    throw Error('Wrong Mac updater name or version');
  return {
    version,
    platforms: {
      'darwin-aarch64': {
        url: 'https://github.com/uulicom/uuli/releases/download/v' + version + '/' + archive,
        signature
      }
    }
  };
}

// The CLI signs the BLAKE2b digest and separately signs the signature plus the trusted comment.
export async function verifyUpdate(file, version, signature, key) {
  const pub = decode(decoded(key)[1]);
  const [, encoded, comment, seal] = decoded(signature);
  const packet = decode(encoded);
  if (
    pub.length !== 42 ||
    packet.length !== 74 ||
    packet.toString('ascii', 0, 2) !== 'ED' ||
    !pub.subarray(2, 10).equals(packet.subarray(2, 10)) ||
    !comment.startsWith('trusted comment: ') ||
    !comment.endsWith('\tfile:' + basename(file) + '\tversion:' + version)
  )
    throw Error('Unexpected updater identity, file or version');
  const signingKey = {
    format: 'der',
    type: 'spki',
    key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), pub.subarray(10)])
  };
  const sig = packet.subarray(10);
  const digest = createHash('blake2b512');
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  if (
    !verify(null, digest.digest(), signingKey, sig) ||
    !verify(
      null,
      Buffer.concat([sig, Buffer.from(comment.slice('trusted comment: '.length))]),
      signingKey,
      decode(seal)
    )
  )
    throw Error('Invalid updater signature');
}

export function sign(file, version) {
  if (!process.env.TAURI_SIGNING_PRIVATE_KEY || !process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD)
    throw Error('Set the Uuli updater signing secrets in release');
  execFileSync(
    process.execPath,
    [
      'node_modules/@tauri-apps/cli/tauri.js',
      'signer',
      'sign',
      '--app-version',
      version,
      resolve(file)
    ],
    { stdio: ['ignore', 'ignore', 'inherit'] }
  );
  return read(file + '.sig');
}
if (import.meta.main) {
  const [mode, file, version] = process.argv.slice(2);
  if (mode === 'sign') sign(file, version);
  else if (mode !== 'verify') throw Error('Expected sign or verify');
  const signature = read(file + '.sig');
  const latest = manifest(version, basename(file), signature);
  await verifyUpdate(file, version, signature, publicKey());
  const path = join(dirname(file), 'latest.json');
  const contents = JSON.stringify(latest, null, 2);
  if (mode === 'sign') writeFileSync(path, contents + '\n');
  else if (read(path) !== contents)
    throw Error('The published manifest must match the verified build');
}
