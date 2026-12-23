#!/usr/bin/env node
// Fetches every model Uuli bundles from the private uulicom/uuli-models releases, checks each
// file against the release's SHA256SUMS, and unpacks it into packages/models/assets:
//   npm run fetch -w @uuli/models                       the latest release
//   npm run fetch -w @uuli/models -- --tag models-2026-12-08
//   npm run fetch -w @uuli/models -- --force            again, even when that release is there
//   npm run fetch-shipping -w @uuli/models              only what a release ships (--shipping)
// A release build fetches with --shipping: the files shipping.json names, each checked against the
// SHA-256 pinned there, into an empty assets folder. It checks the approved voice
// (scripts/shipping.ts).
// It needs the GitHub CLI signed in with access to the repo (`gh auth login`). The app never runs
// this: it bundles what is in assets, including the default dictation model.
// `npm run fetch-public -w @uuli/models` still fetches the public models from Hugging Face, for
// making a new release or for CI.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dictationFiles } from '../src/dictation-files.ts';
import { installModel, intact } from '../src/model-files.ts';
import { fetchShipping, readManifest, WINDOWS_VOICE_TARGET } from './shipping.ts';

const REPO = 'uulicom/uuli-models';
const assets = join(dirname(fileURLToPath(import.meta.url)), '..', 'assets');
const args = process.argv.slice(2);
const force = args.includes('--force');
const tagAt = args.indexOf('--tag');
const asked = tagAt >= 0 ? args[tagAt + 1] : process.env.UULI_MODELS_TAG;

function stop(lines) {
  console.error(['', ...lines, ''].join('\n'));
  process.exit(1);
}

function gh(argv) {
  try {
    return execFileSync('gh', argv, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch (e) {
    if (e.code === 'ENOENT')
      stop([
        'The GitHub CLI is not installed. Install it and sign in, then run this again:',
        '  brew install gh',
        '  gh auth login'
      ]);
    const said = String(e.stderr || e.message).trim();
    if (/auth|log in|login|token/i.test(said))
      stop(['The GitHub CLI is not signed in. Run `gh auth login`, then run this again.', said]);
    if (/not found|could not resolve|404/i.test(said))
      stop([
        `GitHub could not find ${REPO}${asked ? ` or its release ${asked}` : ''}.`,
        'Ask @joshxpierce for access to the repo, then run this again.',
        said
      ]);
    stop([`gh ${argv.join(' ')} failed:`, said]);
  }
}

function sha256(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(file)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')))
      .on('error', reject);
  });
}

async function bundleDictation(manifest) {
  const model = dictationFiles[manifest.dictation];
  if (!model) stop(['Unknown default dictation model.']);
  const folder = join(assets, 'dictation', manifest.dictation);
  if (await intact(folder, model)) return;
  console.log('Fetching ' + manifest.dictation + ' for offline dictation...');
  await installModel(folder, model, fetch, AbortSignal.timeout(1800000));
}

if (args.includes('--shipping')) {
  const manifest = readManifest();
  if (asked && asked !== manifest.tag)
    stop([`A release ships ${manifest.tag}, the tag in shipping.json, not ${asked}.`]);
  try {
    await fetchShipping({
      manifest,
      assets,
      target: process.platform === 'win32' ? WINDOWS_VOICE_TARGET : undefined,
      log: console.log,
      download: (tag, names, into) => {
        const patterns = names.flatMap((name) => ['--pattern', name]);
        gh(['release', 'download', tag, '--repo', REPO, '--dir', into, ...patterns]);
      }
    });
  } catch (e) {
    stop([e.message]);
  }
  await bundleDictation(manifest);
  console.log(`Done: the shipping models of ${manifest.tag} are in ${assets}.`);
  process.exit(0);
}

const tag = asked || gh(['release', 'view', '--repo', REPO, '--json', 'tagName', '-q', '.tagName']);
const stamp = join(assets, 'RELEASE.json');
const manifest = readManifest();
const voice = tag === manifest.tag && manifest.assets.find((a) => a.name.startsWith('uuli-voice-'));
if (
  !force &&
  (!voice || existsSync(join(assets, 'pocket-tts', 'voices', 'uuli.safetensors'))) &&
  existsSync(stamp) &&
  JSON.parse(readFileSync(stamp, 'utf8')).tag === tag
) {
  await bundleDictation(manifest);
  console.log(`The models of ${tag} are already in ${assets}. Add --force to fetch them again.`);
  process.exit(0);
}

const into = join(tmpdir(), `uuli-models-${tag}`);
rmSync(into, { recursive: true, force: true });
mkdirSync(into, { recursive: true });
console.log(`Downloading ${tag} from ${REPO} (about 1.1 GB)...`);
gh(['release', 'download', tag, '--repo', REPO, '--dir', into, '--clobber']);

const sums = readFileSync(join(into, 'SHA256SUMS'), 'utf8')
  .split('\n')
  .map((line) => line.trim().split(/\s+/))
  .filter((parts) => parts.length === 2);
if (sums.length === 0) stop([`${tag} has no SHA256SUMS to check its files against.`]);

// This asset was added after the original release checksums were written.
if (voice) {
  const listed = sums.find(([, name]) => name === voice.name);
  if (listed && listed[0] !== voice.sha256) stop(['Unapproved voice archive checksum.']);
  if (!listed) sums.push([voice.sha256, voice.name]);
}
console.log('Checking each file...');
for (const [want, name] of sums) {
  const got = await sha256(join(into, name));
  if (got !== want) stop([`${name} does not match its checksum. Nothing was unpacked.`]);
}

mkdirSync(assets, { recursive: true });
for (const [, name] of sums) {
  console.log(`  unpacking ${name}`);
  execFileSync('tar', ['-xf', join(into, name), '-C', assets], { stdio: 'inherit' });
}
writeFileSync(
  stamp,
  JSON.stringify(
    { tag, files: sums.map(([, name]) => name), at: new Date().toISOString() },
    null,
    2
  ) + '\n'
);
rmSync(into, { recursive: true, force: true });
await bundleDictation(manifest);
console.log(`Done: the models of ${tag} are in ${assets}.`);
