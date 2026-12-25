// Only the six expected native packages from the current workflow belong on this draft.
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  renameSync,
  readdirSync,
  lstatSync
} from 'node:fs';
import { join } from 'node:path';
import { sha256 } from '../../../packages/models/scripts/shipping.ts';

export function packages(version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('Invalid draft version');
  return {
    'windows-x64': ['Uuli_' + version + '_x64-setup.exe'],
    'windows-arm64': ['Uuli_' + version + '_arm64-setup.exe'],
    'linux-x64': ['Uuli_' + version + '_amd64.deb', 'Uuli-' + version + '-1.x86_64.rpm'],
    'linux-arm64': ['Uuli_' + version + '_arm64.deb', 'Uuli-' + version + '-1.aarch64.rpm']
  };
}

export function setVersion(version) {
  packages(version);
  for (const name of ['tauri.conf.json', 'tauri.packages.conf.json']) {
    const path = join(import.meta.dirname, '../src-tauri', name);
    const config = JSON.parse(readFileSync(path, 'utf8'));
    writeFileSync(path, JSON.stringify({ ...config, version }, null, 2) + '\n');
  }
}

export function draftAssets(version, build) {
  if (!/^\d+-\d+$/.test(build)) throw Error('Invalid build ID');
  return [
    ...Object.values(packages(version))
      .flat()
      .map((name) => name.replace(/(\.[a-z]+)$/, '-' + build + '$1')),
    'SHA256SUMS-desktop-' + build + '.txt'
  ];
}

export const managedDesktopAsset = (name) =>
  /^(?:Uuli_\d+\.\d+\.\d+_(?:(?:x64|arm64)-setup-\d+-\d+\.exe|(?:amd64|arm64)-\d+-\d+\.deb)|Uuli-\d+\.\d+\.\d+-1\.(?:aarch64|x86_64)-\d+-\d+\.rpm|SHA256SUMS-desktop-\d+-\d+\.txt)$/.test(
    name
  );

export async function collect(version, build, source, dest) {
  const names = draftAssets(version, build);
  const expected = Object.values(packages(version)).flat();
  if (readdirSync(source).sort().join('\n') !== [...expected].sort().join('\n'))
    throw Error('Incomplete or unexpected desktop installer set');
  mkdirSync(dest, { recursive: true });
  const sums = [];
  for (const [index, file] of expected.entries()) {
    const input = join(source, file);
    const stat = lstatSync(input);
    if (!stat.isFile() || !stat.size || stat.size >= 2 ** 31)
      throw Error('Invalid release asset: ' + file);
    const output = join(dest, names[index]);
    renameSync(input, output);
    sums.push((await sha256(output)) + '  ' + names[index]);
  }
  writeFileSync(join(dest, names.at(-1)), sums.join('\n') + '\n');
}

if (import.meta.main) {
  const { VERSION, DESKTOP_BUILD, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT } = process.env;
  if (process.argv[2] === 'version') setVersion(VERSION);
  else if (process.argv[2] === 'collect')
    await collect(
      VERSION,
      DESKTOP_BUILD ?? GITHUB_RUN_ID + '-' + GITHUB_RUN_ATTEMPT,
      'installers',
      'dist'
    );
  else throw Error('Use version or collect');
}
