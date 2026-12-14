// Generate from the final app, including any files changed during signing.
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dictationFiles } from '../src/dictation-files.ts';
import { readManifest, sha256, shippingNames } from './shipping.ts';

export async function provenance(app: string, commit: string) {
  if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error('Expected a source commit.');
  const root = join(app, 'Contents', 'Resources', 'server', 'packages', 'models', 'assets');
  const manifest = readManifest();
  const names = shippingNames(manifest);
  const files: { path: string; bytes: number; sha256: string }[] = [];
  async function visit(rel: string) {
    const path = join(root, rel);
    const info = lstatSync(path);
    if (info.isDirectory()) {
      for (const name of readdirSync(path).sort()) await visit(join(rel, name));
    } else if (info.isFile()) {
      files.push({ path: rel, bytes: info.size, sha256: await sha256(path) });
    } else throw new Error('Unexpected model file type.');
  }
  await visit('');
  const receipt = JSON.parse(readFileSync(join(root, 'RELEASE.json'), 'utf8'));
  if (
    receipt.tag !== manifest.tag ||
    !Array.isArray(receipt.files) ||
    JSON.stringify(receipt.files.sort()) !== JSON.stringify(names.sort())
  )
    throw new Error('Unexpected model source.');
  return {
    commit,
    repository: 'uulicom/uuli-models',
    tag: manifest.tag,
    archives: manifest.assets,
    runtime: JSON.parse(readFileSync(new URL('../runtime.json', import.meta.url), 'utf8')),
    dictation: manifest.dictation ? dictationFiles[manifest.dictation] : undefined,
    files
  };
}

if (import.meta.main) {
  const [app, commit] = process.argv.slice(2);
  console.log(JSON.stringify(await provenance(app, commit), null, 2));
}
