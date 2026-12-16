// Builds Uuli.app from the stage, signed for release when there is an identity to sign with, and
// checks the signatures. `npm run bundle` runs it after scripts/stage.ts.
//
// With no APPLE_SIGNING_IDENTITY: the ad-hoc app for this Mac, built as before. Tauri signs the app
// and the Node sidecar ad hoc with Entitlements.plist, and nothing in the stage is signed again.
//
// With APPLE_SIGNING_IDENTITY set to a "Developer ID Application: ..." identity, before Tauri runs:
//   1. Every Mach-O file in stage/server is signed with it, the hardened runtime and a secure
//      timestamp, deepest first. Mach-O files are found by their first bytes, not their names.
//   2. The Node sidecar is signed with Entitlements.node.plist (JIT for V8, nothing more).
//   3. Tauri builds with tauri.release.conf.json: the app gets Entitlements.release.plist, and Node
//      comes in as a plain file, so Tauri does not sign it again with the app's entitlements.
//   4. Tauri notarizes and staples when APPLE_ID, APPLE_PASSWORD and APPLE_TEAM_ID, or
//      APPLE_API_KEY and APPLE_API_ISSUER, are set.
// APPLE_SIGNING_IDENTITY=- builds the same release layout signed ad hoc, to try it on this Mac. An
// ad-hoc signature has no team, so its programs also get disable-library-validation.
//
//   node scripts/sign.ts                 sign if asked, bundle, verify
//   node scripts/sign.ts --verify        verify the built app only
//   node scripts/sign.ts --sign <dir>    sign every Mach-O file under <dir> and stop
//
// The release workflow builds and signs in separate jobs, so the job that runs npm's and Cargo's
// build code holds no signing secret, and the job that holds them runs nothing the build made:
//   node scripts/sign.ts --compile       build job: compile the shell, bundle and sign nothing
//   node scripts/sign.ts --bundle        signing job: sign if asked, bundle the compiled shell,
//                                        check the signatures, run nothing from the app
//   node scripts/sign.ts --verify <app> --expect notarized|adhoc
//                                        a later job with no secrets: every check, the bundled
//                                        Node's run included, on the app from the disk image
//
// docs/decisions/2026-12-10_uuli-is-signed-and-notarized-for-release.md
import { execFileSync, spawnSync } from 'node:child_process';
import {
  closeSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { retainSymbols } from './symbols.ts';

const ROOT = realpathSync(fileURLToPath(new URL('../../..', import.meta.url)));
const DESKTOP = join(ROOT, 'apps', 'desktop');
const TAURI_DIR = join(DESKTOP, 'src-tauri');
const STAGE = join(DESKTOP, 'stage', 'server');
const TRIPLE = 'aarch64-apple-darwin';
const NODE_BIN = join(TAURI_DIR, 'binaries', `node-${TRIPLE}`);
const APP = join(TAURI_DIR, 'target', TRIPLE, 'release', 'bundle', 'macos', 'Uuli.app');
const TAURI = join(ROOT, 'node_modules', '.bin', 'tauri');

/** The entitlements each signed program gets. Libraries and modules get none. */
const ENTITLEMENTS = {
  node: join(TAURI_DIR, 'Entitlements.node.plist'),
  calendar: join(TAURI_DIR, 'Entitlements.calendar.plist')
};
/** Programs in the stage that carry entitlements of their own, by file name. */
const STAGE_ENTITLEMENTS: Record<string, string> = { 'uuli-calendar': ENTITLEMENTS.calendar };

const DISABLE_LIBRARY_VALIDATION = 'com.apple.security.cs.disable-library-validation';

/** What a Mach-O file is, by the file type in its header. */
export type MachOKind = 'executable' | 'library' | 'module' | 'object' | 'other';

const FILE_TYPES: Record<number, MachOKind> = {
  1: 'object', // MH_OBJECT
  2: 'executable', // MH_EXECUTE
  6: 'library', // MH_DYLIB
  8: 'module' // MH_BUNDLE: a Node native module, a Postgres extension
};

/**
 * What kind of Mach-O file this is, or undefined when it is not one. `read` gives `length` bytes
 * from `offset`, fewer at the end of the file. A universal file is judged by its first slice.
 * Java class files share the universal magic; their version takes the place of the slice count.
 */
export function machOKind(read: (offset: number, length: number) => Buffer): MachOKind | undefined {
  const head = read(0, 32);
  if (head.length < 16) return undefined;
  const magic = head.readUInt32BE(0);
  if (magic === 0xcafebabe || magic === 0xcafebabf) {
    const slices = head.readUInt32BE(4);
    if (slices < 1 || slices > 20) return undefined;
    // fat_arch: cputype, cpusubtype, then the offset (32 bits, or 64 bits in fat_arch_64).
    const offset = magic === 0xcafebabe ? head.readUInt32BE(16) : Number(head.readBigUInt64BE(16));
    const slice = read(offset, 16);
    if (slice.length < 16) return undefined;
    return thinKind(slice);
  }
  return thinKind(head);
}

function thinKind(head: Buffer): MachOKind | undefined {
  const magic = head.readUInt32BE(0);
  let type: number;
  if (magic === 0xfeedface || magic === 0xfeedfacf) type = head.readUInt32BE(12);
  else if (magic === 0xcefaedfe || magic === 0xcffaedfe) type = head.readUInt32LE(12);
  else return undefined;
  return FILE_TYPES[type] ?? 'other';
}

/** A file's Mach-O kind, read from its first bytes. */
function fileKind(path: string): MachOKind | undefined {
  const fd = openSync(path, 'r');
  try {
    return machOKind((offset, length) => {
      const buf = Buffer.alloc(length);
      return buf.subarray(0, readSync(fd, buf, 0, length, offset));
    });
  } finally {
    closeSync(fd);
  }
}

/** Every Mach-O file under `dir`, deepest first. Links are skipped: their targets are listed. */
export function findMachO(dir: string): Array<{ path: string; kind: MachOKind }> {
  const out: Array<{ path: string; kind: MachOKind }> = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      const st = lstatSync(p);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) walk(p);
      else if (st.isFile() && st.size >= 16) {
        const kind = fileKind(p);
        if (kind) out.push({ path: p, kind });
      }
    }
  };
  walk(dir);
  return out.sort(
    (a, b) => b.path.split(sep).length - a.path.split(sep).length || a.path.localeCompare(b.path)
  );
}

const isAdHoc = (identity: string) => identity === '-';

/**
 * The entitlements file a program is signed with. Ad hoc, the program also gets
 * disable-library-validation: with no team id it could load none of its own libraries.
 */
function entitlementsFor(
  kind: MachOKind,
  plist: string | undefined,
  identity: string,
  scratch: string
): string | undefined {
  if (kind !== 'executable') return undefined;
  if (!isAdHoc(identity)) return plist;
  const base = plist
    ? readFileSync(plist, 'utf8')
    : '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n</dict>\n</plist>\n';
  const out = join(scratch, `${basename(plist ?? 'none', '.plist')}.adhoc.plist`);
  writeFileSync(
    out,
    base.replace(
      /<\/dict>\s*<\/plist>\s*$/,
      `\t<key>${DISABLE_LIBRARY_VALIDATION}</key>\n\t<true/>\n</dict>\n</plist>\n`
    )
  );
  return out;
}

/** Signs one file with the identity, the hardened runtime and, for a real identity, a timestamp. */
function codesign(path: string, identity: string, entitlements: string | undefined): void {
  execFileSync(
    'codesign',
    [
      '--force',
      '--sign',
      identity,
      '--options',
      'runtime',
      // Notarization needs a secure timestamp. An ad-hoc signature cannot have one.
      isAdHoc(identity) ? '--timestamp=none' : '--timestamp',
      ...(entitlements ? ['--entitlements', entitlements] : []),
      path
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  );
}

/**
 * Signs every Mach-O file under `dir`, deepest first. Object files and other kinds cannot be signed
 * and would fail notarization, so finding one stops the build. Returns the files signed.
 */
export function signTree(dir: string, identity: string): string[] {
  const files = findMachO(dir);
  const unsignable = files.filter((f) => f.kind === 'object' || f.kind === 'other');
  if (unsignable.length) {
    throw new Error(
      `These Mach-O files cannot be signed and would fail notarization. Leave them out of the stage:\n` +
        unsignable.map((f) => `  ${relative(dir, f.path)} (${f.kind})`).join('\n')
    );
  }
  // Extended attributes make codesign refuse a file (Apple's QA1940).
  execFileSync('xattr', ['-cr', dir]);
  const scratch = mkdtempSync(join(tmpdir(), 'uuli-sign-'));
  try {
    for (const f of files) {
      codesign(
        f.path,
        identity,
        entitlementsFor(f.kind, STAGE_ENTITLEMENTS[basename(f.path)], identity, scratch)
      );
      console.log(`Signed ${relative(dir, f.path)} (${f.kind})`);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  return files.map((f) => f.path);
}

/** Signs the Node sidecar with its own entitlements, as Tauri would otherwise give it the app's. */
function signNode(identity: string): void {
  const scratch = mkdtempSync(join(tmpdir(), 'uuli-sign-'));
  try {
    execFileSync('xattr', ['-c', NODE_BIN]);
    codesign(
      NODE_BIN,
      identity,
      entitlementsFor('executable', ENTITLEMENTS.node, identity, scratch)
    );
    console.log(`Signed ${relative(DESKTOP, NODE_BIN)} with ${basename(ENTITLEMENTS.node)}`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Whether Tauri has what it needs to notarize (crates/tauri-bundler, sign.rs). */
function notarizes(): boolean {
  const env = process.env;
  return Boolean(
    (env.APPLE_ID && env.APPLE_PASSWORD && env.APPLE_TEAM_ID) ||
    (env.APPLE_API_KEY && env.APPLE_API_ISSUER)
  );
}

function tauriBuild(configs: string[]): void {
  execFileSync(
    TAURI,
    ['build', '--target', TRIPLE, '--bundles', 'app', ...configs.flatMap((c) => ['--config', c])],
    { cwd: DESKTOP, stdio: 'inherit' }
  );
  console.log(`Private build symbols: ${retainSymbols()}`);
}

// The release overlay adds packaging inputs (server, Node and entitlements).
// Load it only in tauriBundle. Otherwise tauri-build copies the staged server
// into Cargo's target tree while the stage is still being written.
function tauriCompile(): void {
  execFileSync(TAURI, ['build', '--no-bundle', '--target', TRIPLE], {
    cwd: DESKTOP,
    stdio: 'inherit'
  });
}

/** Bundles the shell `tauriCompile` built, without compiling anything. */
function tauriBundle(configs: string[]): void {
  execFileSync(
    TAURI,
    ['bundle', '--target', TRIPLE, '--bundles', 'app', ...configs.flatMap((c) => ['--config', c])],
    { cwd: DESKTOP, stdio: 'inherit' }
  );
}

/** What `codesign -d` says about a file, with its entitlements. */
function describe(path: string): { info: string; entitlements: string } {
  const info = spawnSync('codesign', ['-dvv', path], { encoding: 'utf8' }).stderr;
  const entitlements = spawnSync('codesign', ['-d', '--entitlements', '-', '--xml', path], {
    encoding: 'utf8'
  }).stdout;
  return { info, entitlements };
}

const team = (info: string) => /^TeamIdentifier=(.+)$/m.exec(info)?.[1];

/**
 * Checks the built app: its signature holds, and Node runs JavaScript and WebAssembly and loads
 * every native module inside it. A release build is also checked file by file: every Mach-O file
 * signed with the hardened runtime, by the app's team, and no library validation turned off.
 * `run: false` leaves out the bundled Node's run, for a job that holds signing secrets.
 * `notarized` says whether Gatekeeper and the staple must pass; by default, whether this
 * environment could notarize.
 */
export function verify(
  app: string,
  identity: string | undefined,
  options: { run?: boolean; notarized?: boolean } = {}
): void {
  const { run: runs = true, notarized = notarizes() } = options;
  execFileSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app], {
    stdio: 'inherit'
  });
  console.log('Verify: codesign --verify --deep --strict passed.');

  const contents = join(app, 'Contents');
  const node = join(contents, 'MacOS', 'node');
  const files = findMachO(contents);
  if (identity) {
    const appTeam = team(describe(app).info);
    const problems: string[] = [];
    for (const f of files) {
      const { info, entitlements } = describe(f.path);
      const name = relative(contents, f.path);
      if (!/flags=0x[0-9a-f]*\(.*runtime.*\)/.test(info))
        problems.push(`${name}: no hardened runtime`);
      if (!isAdHoc(identity) && team(info) !== appTeam)
        problems.push(`${name}: team ${team(info)}, not the app's ${appTeam}`);
      if (!isAdHoc(identity) && entitlements.includes(DISABLE_LIBRARY_VALIDATION))
        problems.push(`${name}: library validation is off`);
      if (f.path === node && !entitlements.includes('com.apple.security.cs.allow-jit'))
        problems.push(`${name}: no allow-jit, so V8 cannot start`);
    }
    const shell = describe(join(contents, 'MacOS', 'uuli')).entitlements;
    if (shell.includes('allow-jit') || shell.includes('allow-unsigned-executable-memory'))
      problems.push('MacOS/uuli: the app has JIT entitlements');
    if (problems.length) throw new Error(`Verify failed:\n  ${problems.join('\n  ')}`);
    console.log(
      `Verify: ${files.length} Mach-O files, each with the hardened runtime and the app's team.`
    );
  }

  if (runs) runNode(node, files);
  else console.log('Verify: the bundled Node is not run here. A later job runs it.');

  if (!identity || isAdHoc(identity)) {
    console.log(
      'Verify: Gatekeeper refuses an ad-hoc app, as expected. A Developer ID build is checked with:\n' +
        `  spctl --assess --type execute --verbose=4 "${app}"`
    );
    return;
  }
  const spctl = spawnSync('spctl', ['--assess', '--type', 'execute', '--verbose=4', app], {
    encoding: 'utf8'
  });
  console.log(`spctl: ${(spctl.stdout + spctl.stderr).trim()}`);
  if (!notarized) {
    console.log(
      'Verify: not notarized, so spctl says "Unnotarized Developer ID" and Gatekeeper blocks it on another Mac.'
    );
    return;
  }
  if (spctl.status !== 0) throw new Error('Gatekeeper refused the notarized app');
  execFileSync('xcrun', ['stapler', 'validate', app], { stdio: 'inherit' });
  console.log('Verify: notarized, stapled and accepted by Gatekeeper.');
}

/** The bundled Node under its own signature: JIT, WebAssembly, and every native module it ships. */
function runNode(node: string, files: Array<{ path: string; kind: MachOKind }>): void {
  const modules = files.filter((f) => f.path.endsWith('.node'));
  const check = `
    let n = 0; for (let i = 0; i < 1e7; i++) n += i % 3;
    const wasm = new Uint8Array([0,97,115,109,1,0,0,0,1,7,1,96,2,127,127,1,127,3,2,1,0,7,7,1,3,97,100,100,0,0,10,9,1,7,0,32,0,32,1,106,11]);
    const add = new WebAssembly.Instance(new WebAssembly.Module(wasm)).exports.add;
    if (add(2, 3) !== 5) throw new Error('WebAssembly gave the wrong answer');
    for (const path of process.argv.slice(1)) process.dlopen({ exports: {} }, path);
  `;
  const run = spawnSync(node, ['--disable-sigusr1', '-e', check, ...modules.map((m) => m.path)], {
    encoding: 'utf8',
    env: { HOME: process.env.HOME ?? '', PATH: '/usr/bin:/bin' }
  });
  if (run.status !== 0) throw new Error(`The bundled Node failed its check:\n${run.stderr}`);
  console.log(
    `Verify: the bundled Node ran JavaScript and WebAssembly and loaded every native module (${modules.length}).`
  );
}

function main(): void {
  if (process.platform !== 'darwin') throw new Error('sign.ts signs the Mac app; run it on a Mac.');
  const args = process.argv.slice(2);
  const identity = process.env.APPLE_SIGNING_IDENTITY || undefined;

  if (args[0] === '--sign') {
    if (!args[1]) throw new Error('Name the folder: node scripts/sign.ts --sign <dir>');
    const files = signTree(args[1], identity ?? '-');
    console.log(`Signed ${files.length} Mach-O files under ${args[1]} with ${identity ?? '-'}.`);
    return;
  }
  if (args[0] === '--verify') {
    const app = args[1] && !args[1].startsWith('--') ? args[1] : APP;
    const at = args.indexOf('--expect');
    if (at < 0) return verify(app, identity);
    const expect = args[at + 1];
    if (expect === 'adhoc') return verify(app, undefined);
    // Any name but "-" asks for the release checks; the team is read from the app itself.
    if (expect === 'notarized') return verify(app, 'Developer ID Application', { notarized: true });
    throw new Error('--expect takes notarized or adhoc.');
  }
  if (args[0] === '--compile') {
    tauriCompile();
    return;
  }
  // --bundle: the shell is compiled already, and nothing the build made is run.
  const split = args[0] === '--bundle';
  const bundle = split ? tauriBundle : tauriBuild;
  const checks = { run: !split };

  if (!identity) {
    console.log('No APPLE_SIGNING_IDENTITY: the ad-hoc app for this Mac.');
    bundle(['src-tauri/tauri.bundle.conf.json']);
    verify(APP, undefined, checks);
    return;
  }
  if (isAdHoc(identity)) {
    if (notarizes())
      throw new Error(
        'An ad-hoc app cannot be notarized: unset the APPLE_ID or APPLE_API_KEY variables.'
      );
    console.log('APPLE_SIGNING_IDENTITY=-: the release layout, signed ad hoc, for this Mac only.');
  } else if (!/^Developer ID Application: /.test(identity) && !/^[0-9A-F]{40}$/i.test(identity)) {
    throw new Error(
      `A release is signed with a "Developer ID Application: ..." identity, not "${identity}".`
    );
  } else if (!notarizes()) {
    console.log(
      'No notarization credentials (APPLE_ID, APPLE_PASSWORD, APPLE_TEAM_ID, or APPLE_API_KEY, APPLE_API_ISSUER):\n' +
        'the app is signed but not notarized.'
    );
  }
  const signed = signTree(STAGE, identity);
  console.log(`Signed ${signed.length} Mach-O files in the stage.`);
  signNode(identity);
  bundle(['src-tauri/tauri.release.conf.json']);
  verify(APP, identity, checks);
}

if (import.meta.main) main();
