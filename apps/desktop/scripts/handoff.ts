// Carries what the release's build job made to its signing job, and nothing else: the staged
// server, the bundled Node and the compiled shell, in one tar.
//
//   node apps/desktop/scripts/handoff.ts pack <out.tar>           prints the tar's SHA-256
//   node apps/desktop/scripts/handoff.ts unpack <in.tar> <sha256>
//
// The signing job holds the signing secrets, so it trusts nothing in the tar. Unpack refuses a
// tar that is not the one the build job named, or that holds any path but those three, so a
// build cannot replace a script or an entitlements file the signing job runs. It unpacks into an
// empty folder and moves the three into place. Node built-ins only.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DESKTOP = fileURLToPath(new URL('..', import.meta.url));
const TRIPLE = 'aarch64-apple-darwin';

/** What crosses, as paths under apps/desktop. The first is a folder, the others files. */
export const STAGE = 'stage/server';
export const PROGRAMS = [
  `src-tauri/binaries/node-${TRIPLE}`,
  `src-tauri/target/${TRIPLE}/release/uuli`
];

function sha256(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(path)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')))
      .on('error', reject);
  });
}

/** The entries of a tar listing that are not the stage, Node or the shell. */
export function strays(listing: string): string[] {
  return listing
    .split('\n')
    .filter((entry) => entry !== '')
    .filter(
      (entry) =>
        entry.startsWith('/') ||
        entry.split('/').includes('..') ||
        !(entry.startsWith(STAGE + '/') || PROGRAMS.includes(entry))
    );
}

/** Packs the three from `desktop` into `out`, and returns the tar's SHA-256. */
export async function pack(desktop: string, out: string): Promise<string> {
  for (const part of [STAGE, ...PROGRAMS])
    if (!existsSync(join(desktop, part))) throw new Error(`Nothing to pack at ${part}.`);
  mkdirSync(dirname(out), { recursive: true });
  // A tar keeps the permissions an artifact would lose. No AppleDouble files beside each file.
  execFileSync('tar', ['-cf', out, '-C', desktop, STAGE, ...PROGRAMS], {
    env: { ...process.env, COPYFILE_DISABLE: '1' }
  });
  return sha256(out);
}

/** Unpacks a tar from `pack` into `desktop`, where none of the three may be yet. */
export async function unpack(desktop: string, tar: string, want: string): Promise<void> {
  const got = await sha256(tar);
  if (got !== want) throw new Error(`The tar's SHA-256 is ${got}, not the build's ${want}.`);
  const listing = execFileSync('tar', ['-tf', tar], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024
  });
  const bad = strays(listing);
  if (bad.length) throw new Error(`The tar holds a path the signing job does not take: ${bad[0]}`);
  for (const part of [STAGE, ...PROGRAMS])
    if (existsSync(join(desktop, part))) throw new Error(`${part} is already here.`);

  // Beside where the parts go, so each move is a rename on one disk.
  const scratch = mkdtempSync(join(desktop, 'handoff-'));
  try {
    execFileSync('tar', ['-xf', tar, '-C', scratch], { stdio: 'inherit' });
    if (!lstatSync(join(scratch, STAGE)).isDirectory())
      throw new Error(`${STAGE} is not a folder.`);
    for (const program of PROGRAMS)
      if (!lstatSync(join(scratch, program)).isFile())
        throw new Error(`${program} is not a plain file.`);
    for (const part of [STAGE, ...PROGRAMS]) {
      mkdirSync(dirname(join(desktop, part)), { recursive: true });
      renameSync(join(scratch, part), join(desktop, part));
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const [command, tar, want] = process.argv.slice(2);
  if (command === 'pack' && tar) console.log(await pack(DESKTOP, tar));
  else if (command === 'unpack' && tar && want) await unpack(DESKTOP, tar, want);
  else throw new Error('handoff.ts pack <out.tar>, or handoff.ts unpack <in.tar> <sha256>');
}

if (import.meta.main) await main();
