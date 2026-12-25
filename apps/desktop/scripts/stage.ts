// Stages the core server for the app: apps/desktop/stage/server/ becomes the
// app's Resources/server folder. Node runs it from there with no TypeScript,
// no Vite and no workspace links, so the layout is plain:
//
//   stage/server/apps/core/build/          the core, from vite build
//   stage/server/apps/core/package.json
//   stage/server/node_modules/             the production packages the core needs, copied
//                                          from this repo's node_modules at the installed versions
//   stage/server/node_modules/@uuli/*      the workspace packages, as JavaScript, with their files
//   stage/server/packages/models/assets/   the bundled models, when they have been fetched
//   stage/server/licenses/                 LICENSE, NOTICE and the third-party licence texts
//   stage/server/bin/uuli-calendar         the calendar helper (EventKit), on the Mac
//   stage/server/bin/uuli-read-scan        the scan reader (Vision text recognition), on the Mac
//   stage/server/bin/uuli-screen           the pill's one picture of a window or region, on the Mac
//
// It stages for the platform it runs on, including Linux on ARM64 and x64,
// and copies Node 24 to stage/node on Linux or src-tauri/binaries/node-<target triple>
// (`.exe` on Windows), the sidecar the app carries. `--smoke` then starts the
// staged core on port 4690 with a throwaway home and checks that /api/health
// answers and that it quits when the app asks it to: SIGTERM on the Mac and Linux, its
// stdin closing on Windows, which has no SIGTERM.
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { stageWindowsModels } from './windows-models.ts';
import { dictationFiles } from '../../../packages/models/src/dictation-files.ts';
import { readManifest } from '../../../packages/models/scripts/shipping.ts';

/**
 * The platforms the app is staged for, by Node's `<platform>-<arch>`, with the
 * Rust target triple Tauri names the Node sidecar by. The onnxruntime-node
 * library kept is the one in `bin/napi-v6/<platform>/<arch>`.
 */
const TRIPLES: Record<string, string> = {
  'darwin-arm64': 'aarch64-apple-darwin',
  'linux-arm64': 'aarch64-unknown-linux-gnu',
  'linux-x64': 'x86_64-unknown-linux-gnu',
  'win32-x64': 'x86_64-pc-windows-msvc',
  'win32-arm64': 'aarch64-pc-windows-msvc'
};
const WINDOWS = process.platform === 'win32';

const ROOT = realpathSync(fileURLToPath(new URL('../../..', import.meta.url)));
const DESKTOP = join(ROOT, 'apps', 'desktop');
const STAGE = join(DESKTOP, 'stage', 'server');
export const TRIPLE = TRIPLES[`${process.platform}-${process.arch}`];
// An externalBin named node would overwrite the distribution's /usr/bin/node.
const NODE_BIN =
  process.platform === 'linux'
    ? join(DESKTOP, 'stage', 'node')
    : join(DESKTOP, 'src-tauri', 'binaries', `node-${TRIPLE}${WINDOWS ? '.exe' : ''}`);
const SCOPE = '@uuli/';
/** Parts of a workspace package the server never reads. */
const LEAVE_OUT = new Set([
  'node_modules',
  'test',
  'tests',
  'scripts',
  'assets',
  'dev-assets',
  '.build',
  'tsconfig.json',
  '.turbo'
]);
/**
 * Packages left out although something depends on them. transformers' Node
 * build carries the ONNX web runtime inline and loads onnxruntime-node
 * instead, so the 140 MB onnxruntime-web package is never read.
 */
const SKIP = new Set(['onnxruntime-web', 'sharp']);
/**
 * transformers imports sharp at load time to decode images, which Uuli never asks of it, and sharp
 * carries libvips under the LGPL. The app gets a stub in its place (`stageSharpStub`) and none of
 * sharp's native packages.
 */
const SKIP_SCOPES = ['@img/'];
// Windows bindings and Linux's exclusive Trash rename use koffi. Leave
// its unsigned native library out of the Mac app.
if (process.platform === 'darwin') {
  SKIP.add('koffi');
  SKIP.add('tesseract.js-core');
  SKIP.add('@tesseract.js-data/eng');
}

// Stage one offline LSTM engine and the small English recognition data only.
export function stagesOcrFile(name: string, path: string) {
  if (!path || /^(?:package.json|license.*|readme.*)$/i.test(path)) return true;
  if (name === 'tesseract.js-core') return /^tesseract-core-lstm[.](?:js|wasm)$/.test(path);
  if (name === '@tesseract.js-data/eng')
    return path === '4.0.0_best_int' || path === join('4.0.0_best_int', 'eng.traineddata.gz');
  return true;
}

// npm is a .cmd file on Windows, which only cmd.exe runs.
const run = (cmd: string, args: string[], cwd = ROOT) =>
  WINDOWS
    ? execFileSync('cmd.exe', ['/d', '/s', '/c', cmd, ...args], { cwd, stdio: 'inherit' })
    : execFileSync(cmd, args, { cwd, stdio: 'inherit' });
const readJson = (p: string) => JSON.parse(readFileSync(p, 'utf8'));

/** The workspace packages, by name: `@uuli/memory` to `packages/memory`. */
function workspaces(): Map<string, string> {
  const out = new Map<string, string>();
  for (const dir of readdirSync(join(ROOT, 'packages'))) {
    const pkg = join(ROOT, 'packages', dir, 'package.json');
    if (existsSync(pkg)) out.set(readJson(pkg).name, join(ROOT, 'packages', dir));
  }
  return out;
}

/** Where a folder of the repo lands in the stage. */
function stagePath(dir: string): string {
  const rel = relative(ROOT, dir);
  const parts = rel.split(sep);
  // packages/<dir>/... ships as node_modules/@uuli/<name>/...
  if (parts[0] === 'packages') {
    const name = readJson(join(ROOT, 'packages', parts[1], 'package.json')).name;
    return join(STAGE, 'node_modules', name, ...parts.slice(2));
  }
  return join(STAGE, rel);
}

/** Finds `name` the way Node would from `from`, without leaving the repo. */
function resolvePackage(name: string, from: string): string | undefined {
  for (let dir = from; dir.startsWith(ROOT); dir = dirname(dir)) {
    const candidate = join(dir, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate);
    if (dir === ROOT) break;
  }
  return undefined;
}

/**
 * Copies every package the core needs at run time, starting from the
 * dependencies of the core and the workspace packages, and following each
 * package's own dependencies and optional dependencies. Dev dependencies are
 * never followed. Returns the third-party packages copied, by folder.
 */
function copyDependencies(ws: Map<string, string>): Set<string> {
  const seen = new Set<string>();
  const queue: Array<[string, string]> = [];
  const enqueue = (dir: string) => {
    const pkg = readJson(join(dir, 'package.json'));
    const names = [
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.optionalDependencies ?? {})
    ];
    for (const name of names) queue.push([name, dir]);
  };
  enqueue(join(ROOT, 'apps', 'core'));
  for (const dir of ws.values()) enqueue(dir);

  while (queue.length) {
    const [name, from] = queue.shift()!;
    if (name.startsWith(SCOPE) || SKIP.has(name) || SKIP_SCOPES.some((s) => name.startsWith(s)))
      continue;
    const dir = resolvePackage(name, from);
    if (!dir) {
      // An optional dependency for another platform is not installed here.
      continue;
    }
    if (seen.has(dir)) continue;
    seen.add(dir);
    cpSync(dir, stagePath(dir), {
      recursive: true,
      // Nested node_modules come over one package at a time, as they are needed.
      filter: (src) =>
        stagesOcrFile(name, relative(dir, src)) &&
        !relative(dir, src).split(sep).includes('node_modules') &&
        !/\.(map|d\.[cm]?ts)$/.test(src)
    });
    enqueue(dir);
  }
  return seen;
}

/** What stands in for sharp: truthy, so transformers loads, and it throws if ever called. */
export const SHARP_STUB = `export default function sharp() {
  throw new Error('Uuli does not decode images through sharp.');
}
`;

/** The sharp stub, at node_modules/sharp in the staged server. */
function stageSharpStub(): void {
  const dir = join(STAGE, 'node_modules', 'sharp');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify(
      {
        name: 'sharp',
        version: '0.0.0-uuli-stub',
        private: true,
        type: 'module',
        main: 'index.js'
      },
      null,
      2
    ) + '\n'
  );
  writeFileSync(join(dir, 'index.js'), SHARP_STUB);
}

/** onnxruntime-node ships every platform's library. The app needs this one's. */
function pruneOnnx(dir: string): void {
  const napi = join(dir, 'bin', 'napi-v6');
  if (!existsSync(napi)) return;
  for (const platform of readdirSync(napi)) {
    if (platform !== process.platform) {
      rmSync(join(napi, platform), { recursive: true, force: true });
    }
  }
  const kept = join(napi, process.platform);
  if (existsSync(kept)) {
    for (const arch of readdirSync(kept)) {
      if (arch !== process.arch) rmSync(join(kept, arch), { recursive: true, force: true });
    }
    // npm ships the Mac library twice; the binding links libonnxruntime.1.dylib only.
    const libs = join(kept, process.arch);
    for (const name of existsSync(libs) ? readdirSync(libs) : []) {
      if (/^libonnxruntime\.\d+\.\d+\.\d+\.dylib$/.test(name)) rmSync(join(libs, name));
    }
  }
}

/**
 * koffi's native library is its own package per platform
 * (`@koromix/koffi-<platform>-<arch>`). The app needs this one's.
 */
function pruneKoffi(): void {
  const scope = join(STAGE, 'node_modules', '@koromix');
  for (const name of existsSync(scope) ? readdirSync(scope) : []) {
    if (name !== `koffi-${process.platform}-${process.arch}`) {
      rmSync(join(scope, name), { recursive: true, force: true });
    }
  }
}

/** A .ts file as plain JavaScript, with its relative imports pointing at .js. */
function compile(file: string): void {
  const js = stripTypeScriptTypes(readFileSync(file, 'utf8'), { mode: 'strip' }).replace(
    /((?:from|import)\s*\(?\s*['"])(\.{1,2}\/[^'"]+)\.ts(['"])/g,
    '$1$2.js$3'
  );
  writeFileSync(file.replace(/\.ts$/, '.js'), js);
  rmSync(file);
}

function compileAll(dir: string): void {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) compileAll(p);
    else if (name.endsWith('.ts') && !name.endsWith('.d.ts')) compile(p);
  }
}

/** A workspace package, whole but for tests and tooling, as JavaScript. */
function stageWorkspace(name: string, from: string): void {
  const to = join(STAGE, 'node_modules', name);
  mkdirSync(to, { recursive: true });
  cpSync(from, to, {
    recursive: true,
    filter: (src) => {
      const rel = relative(from, src);
      if (rel === '') return true;
      const first = rel.split(sep)[0];
      return !LEAVE_OUT.has(first) && !(rel === first && first.endsWith('.md'));
    }
  });
  compileAll(to);
  const pkg = readJson(join(from, 'package.json'));
  const toJs = (v: unknown): unknown =>
    typeof v === 'string'
      ? v.replace(/\.ts$/, '.js')
      : v && typeof v === 'object'
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toJs(x)]))
        : v;
  writeFileSync(
    join(to, 'package.json'),
    JSON.stringify(
      {
        name: pkg.name,
        version: pkg.version,
        type: 'module',
        exports: toJs(pkg.exports),
        imports: toJs(pkg.imports),
        dependencies: pkg.dependencies
      },
      null,
      2
    ) + '\n'
  );
}

function stageCore(): void {
  const core = join(STAGE, 'apps', 'core');
  cpSync(join(ROOT, 'apps', 'core', 'build'), join(core, 'build'), { recursive: true });
  copyFileSync(join(ROOT, 'apps', 'core', 'mcp-bridge.mjs'), join(core, 'mcp-bridge.mjs'));
  const pkg = readJson(join(ROOT, 'apps', 'core', 'package.json'));
  writeFileSync(
    join(core, 'package.json'),
    JSON.stringify(
      { name: pkg.name, version: pkg.version, private: true, type: 'module' },
      null,
      2
    ) + '\n'
  );
}

// Only the two 384-dimensional embedders work with the app's database.
const evaluationModel = join('Xenova', 'multilingual-e5-base');
const voiceDir = join('pocket-tts', 'voices');
const voiceFile = join(voiceDir, 'uuli.safetensors');

const dictation = readManifest().dictation;
const pinnedFiles = dictation
  ? dictationFiles[dictation].files.map(([file]) => join('dictation', dictation, file))
  : [];

export function stagesModelFile(
  relativePath: string,
  target = `${process.platform}-${process.arch}`
): boolean {
  const [family, name] = relativePath.split(sep);
  if (family === 'pocket-tts' && /^(darwin|win32|linux)-/.test(name)) return name === target;
  if (relativePath === evaluationModel || relativePath.startsWith(evaluationModel + sep))
    return false;
  return !relativePath.startsWith(voiceDir + sep) || relativePath === voiceFile;
}

/** The bundled models, at <resources>/server/packages/models/assets. */
export function shipsWithPacks(path: string) {
  return (
    path === '' ||
    path === 'RELEASE.json' ||
    pinnedFiles.some((file) => path === file || file.startsWith(path + sep)) ||
    path === 'pocket-tts' ||
    path === voiceDir ||
    path === voiceFile ||
    path === join('pocket-tts', 'darwin-arm64') ||
    path.startsWith(join('pocket-tts', 'darwin-arm64') + sep) ||
    ['NOTICE.txt', 'VERSIONS.json'].some((name) => path === join('pocket-tts', name))
  );
}

function stageModels(): void {
  const from = join(ROOT, 'packages', 'models', 'assets');
  if (!existsSync(from)) {
    console.log('No packages/models/assets yet; the app ships without bundled models.');
    return;
  }
  // Worktrees can share these weights through links. The bundler needs the files themselves.
  const packs = process.argv.includes('--runtime-packs');
  const to = join(STAGE, 'packages', 'models', 'assets');
  if (WINDOWS) {
    if (packs) throw Error('Runtime pack downloads are not configured on Windows.');
    return stageWindowsModels(from, to);
  }
  cpSync(from, to, {
    recursive: true,
    dereference: true,
    filter: (src) => (packs ? shipsWithPacks : stagesModelFile)(relative(from, src))
  });
  if (packs) {
    writeFileSync(join(to, 'runtime-packs'), '1');
    execFileSync(
      process.execPath,
      [join(ROOT, 'scripts/setup-clips.mjs'), from, join(STAGE, 'setup-clips')],
      { stdio: 'inherit' }
    );
  }
}

/**
 * Uuli's licence, its NOTICE and the third-party licence texts NOTICE names, at
 * <resources>/server/licenses, so every copy of the app carries them.
 */
function stageLicenses(): void {
  const to = join(STAGE, 'licenses');
  mkdirSync(to, { recursive: true });
  for (const name of ['LICENSE', 'NOTICE']) copyFileSync(join(ROOT, name), join(to, name));
  cpSync(join(ROOT, 'licenses'), to, { recursive: true });
}

/**
 * Uuli's own Postgres for this system, at <resources>/server/packages/postgres/assets/<target>,
 * when it has been built (npm run build-postgres -w @uuli/postgres). Without it the app keeps its
 * memory in PGlite.
 */
function stagePostgres(): boolean {
  const target = `${process.platform}-${process.arch}`;
  const from = join(ROOT, 'packages', 'postgres', 'assets', target);
  if (!existsSync(from)) {
    console.log(`No Postgres build for ${target}; the app keeps its memory in PGlite.`);
    return false;
  }
  cpSync(from, join(STAGE, 'packages', 'postgres', 'assets', target), { recursive: true });
  return true;
}

/**
 * The calendar helper, at <resources>/server/bin/uuli-calendar, on the Mac only: EventKit for a
 * change the user asked for, run by the core from inside Uuli.app so macOS asks for calendar
 * access for Uuli itself (`helpers/calendar.swift`). Built with the Command Line Tools' swiftc;
 * without it the app reads the calendar but says it cannot change it.
 * docs/decisions/2026-12-08_uuli-changes-your-calendar-when-you-ask.md
 */
function stageCalendarHelper(): void {
  if (process.platform !== 'darwin') return;
  const to = join(STAGE, 'bin', 'uuli-calendar');
  mkdirSync(dirname(to), { recursive: true });
  try {
    execFileSync(
      'swiftc',
      [
        '-O',
        '-target',
        'arm64-apple-macos13.0',
        '-o',
        to,
        join(DESKTOP, 'helpers', 'calendar.swift')
      ],
      { stdio: 'inherit' }
    );
  } catch {
    console.log(
      'No swiftc here; the app ships without the calendar helper and cannot change the calendar.'
    );
  }
}

/**
 * Preview inspection uses a separate offscreen WebKit helper without Screen Recording.
 * The screen helper, at <resources>/server/bin/uuli-screen, on the Mac only: one picture of a
 * window or a region when the user asks the pill about it, and the words in it, read offline
 * (`helpers/screen.swift`). Run by the core from inside Uuli.app, so macOS asks for Screen
 * Recording for Uuli itself. Computer Use also requires this helper.
 * docs/decisions/2026-12-11_the-pill-sees-the-window-when-you-ask.md
 */
function stageCaptureHelpers(): void {
  if (process.platform !== 'darwin') return;
  for (const name of ['screen', 'preview-inspect']) {
    const to = join(STAGE, 'bin', 'uuli-' + name);
    mkdirSync(dirname(to), { recursive: true });
    execFileSync(
      'swiftc',
      [
        '-O',
        '-target',
        'arm64-apple-macos13.0',
        '-o',
        to,
        join(DESKTOP, 'helpers', name + '.swift')
      ],
      { stdio: 'inherit' }
    );
  }
}

/**
 * The scan reader, at <resources>/server/bin/uuli-read-scan, on the Mac only: macOS's own text
 * recognition (Vision) for a scanned PDF page or a photo of paper, offline (`helpers/read-scan.swift`).
 * Built with the Command Line Tools' swiftc; without it the app reads no scans.
 * docs/decisions/2026-12-08_uuli-reads-scans-on-the-mac.md
 */
function stageScanHelper(): void {
  if (process.platform !== 'darwin') return;
  const to = join(STAGE, 'bin', 'uuli-read-scan');
  mkdirSync(dirname(to), { recursive: true });
  try {
    execFileSync(
      'swiftc',
      [
        '-O',
        '-target',
        'arm64-apple-macos13.0',
        '-o',
        to,
        join(DESKTOP, 'helpers', 'read-scan.swift')
      ],
      { stdio: 'inherit' }
    );
  } catch {
    console.log('No swiftc here; the app ships without the scan reader and reads no scans.');
  }
}

/** The Node the app carries: this one, which must be Node 24 on a platform in TRIPLES. */
function stageNode(): void {
  if (!TRIPLE) {
    throw new Error(
      `Stage on Apple Silicon, Windows ARM64/x64 or Linux ARM64/x64 (this is ${process.platform} ${process.arch}).`
    );
  }
  if (!process.version.startsWith('v24.')) {
    throw new Error(`Stage with Node 24 (this is ${process.version}).`);
  }
  mkdirSync(dirname(NODE_BIN), { recursive: true });
  copyFileSync(process.execPath, NODE_BIN);
  chmodSync(NODE_BIN, 0o755);
}

/** A folder's size, counted here because Windows has no `du`. */
function size(dir: string): string {
  const bytes = (p: string): number =>
    statSync(p).isDirectory()
      ? readdirSync(p).reduce((sum, name) => sum + bytes(join(p, name)), 0)
      : statSync(p).size;
  return `${Math.round(bytes(dir) / 1e6)} MB`;
}

// A chat driver can run without permission to use any connected service.
export async function checkChatDefaults(chat: Response) {
  if (!chat.ok) throw Error(`The chat tools preview returned HTTP ${chat.status}.`);
  const state = (await chat.json()) as Record<string, unknown> | null;
  const defaults = {
    available: true,
    connectors: false,
    keychain: false,
    permissions: [],
    grants: [],
    skills: null,
    commands: null,
    otherPreviews: false
  };
  for (const [field, expected] of Object.entries(defaults)) {
    if (!isDeepStrictEqual(state?.[field], expected))
      throw Error(`Unexpected ${field} setting for chat tools on a new profile.`);
  }
}

/** Start the staged core on a spare port and home, and wait for it to answer. */
async function smoke(withPostgres: boolean): Promise<void> {
  const port = 4690;
  // Another server on the port would answer for the stage (seen 10 Dec 2026).
  const taken = await fetch(`http://127.0.0.1:${port}/`, {
    signal: AbortSignal.timeout(1000)
  }).then(
    () => true,
    () => false
  );
  if (taken) throw new Error(`Port ${port} is in use: stop what listens there, then stage again`);
  const home = mkdtempSync(join(tmpdir(), 'uuli-smoke-'));
  mkdirSync(join(home, 'Downloads'), { recursive: true });
  // As the app starts it (src-tauri/src/server.rs): no inspector on SIGUSR1, and the window's key
  // as the first line on stdin, sent back as the cookie the core names for its port.
  const key = randomBytes(32).toString('hex');
  const headers = { cookie: `uuli_key_${port}=${key}` };
  const child = spawn(
    NODE_BIN,
    ['--disable-sigusr1', join(STAGE, 'apps', 'core', 'build', 'index.js')],
    {
      cwd: join(STAGE, 'apps', 'core'),
      env: {
        ...process.env,
        PORT: String(port),
        UULI_PORT: String(port),
        HOST: '127.0.0.1',
        ORIGIN: `http://127.0.0.1:${port}`,
        HOME: home,
        USERPROFILE: home,
        // Windows resolves the profile and the log directory independently.
        ...(WINDOWS
          ? {
              APPDATA: join(home, 'AppData', 'Roaming'),
              LOCALAPPDATA: join(home, 'AppData', 'Local')
            }
          : {}),
        UULI_DIAGNOSTICS: '1',
        UULI_APP: '1',
        UULI_HOME: home,
        UULI_RESOURCES: dirname(STAGE),
        SHUTDOWN_TIMEOUT: '1',
        BODY_SIZE_LIMIT: '50M'
      },
      // A held stdin, as the app gives it: the server quits when it closes.
      stdio: ['pipe', 'inherit', 'inherit']
    }
  );
  child.stdin.write(`${key}\n`);
  try {
    for (let i = 0; i < 90; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      const ok = await fetch(`http://127.0.0.1:${port}/api/health`, {
        headers,
        signal: AbortSignal.timeout(2000)
      }).then(
        (r) => r.ok,
        () => false
      );
      if (ok) {
        console.log(`Smoke: the staged core answered on ${port}.`);
        // Without the key it answers nothing.
        const locked = await fetch(`http://127.0.0.1:${port}/api/health`);
        if (locked.status !== 401) throw new Error(`Without the key it answered ${locked.status}`);
        console.log('Smoke: without the key it answered 401.');
        // Memory opens on Uuli's own Postgres when it was staged, from the staged binaries.
        const h = (await fetch(`http://127.0.0.1:${port}/api/health?memory=1`, {
          headers,
          signal: AbortSignal.timeout(120_000)
        }).then((r) => r.json())) as { memory?: string };
        const want = withPostgres ? 'postgres' : 'pglite';
        if (h.memory !== want) throw new Error(`Memory opened on ${h.memory}, not ${want}`);
        console.log(`Smoke: memory opened on ${h.memory}.`);

        // Exercise both installed profiles without pairing, opening a listener or signing in.
        const origin = `http://127.0.0.1:${port}`;
        const remote = origin + '/api/remote';
        if ((await fetch(remote)).status !== 401)
          throw Error('Pairing status needs the window key');
        for (const action of ['direct', 'relay']) {
          const response = await fetch(
            remote,
            action === 'direct'
              ? { headers }
              : {
                  method: 'POST',
                  headers: {
                    ...headers,
                    origin,
                    'content-type': 'application/json',
                    'x-uuli-devices': '1'
                  },
                  body: JSON.stringify({ action, command: { action: 'status' } })
                }
          );
          if (!response.ok) throw Error(`Installed ${action} status failed (${response.status})`);
          const profile = (await response.json()) as Record<string, unknown>;
          if (
            profile.available !== true ||
            profile.instance !== 'Uuli' ||
            profile.relayKind !== 'relay' ||
            profile.mode !== 'off' ||
            profile.directAvailable ||
            profile.signedIn ||
            profile.relayOnline
          )
            throw Error(`Unexpected installed ${action} defaults`);
        }
        console.log(
          'Smoke: direct and production relay pairing require the window key and start off.'
        );
        if (process.platform === 'darwin') {
          const caps = (await fetch(`http://127.0.0.1:${port}/api/platform`, { headers }).then(
            (r) => r.json()
          )) as { macDesktop?: boolean; voiceControl?: boolean };
          if (!caps.macDesktop || !caps.voiceControl)
            throw Error('Mac desktop features missing from release');
          const creds = await fetch(`http://127.0.0.1:${port}/api/credentials`, { headers });
          if (!creds.ok) throw Error('Project credentials unavailable: ' + creds.status);
          console.log('Smoke: desktop features and project credentials available.');
          const chat = await fetch(`http://127.0.0.1:${port}/api/agent-tools?preview`, { headers });
          await checkChatDefaults(chat);
          console.log('Smoke: desktop chat tools are available with permissions off.');
        }
        if (WINDOWS) {
          const caps = await fetch(`http://127.0.0.1:${port}/api/platform`, { headers }).then((r) =>
            r.json()
          );
          if (
            caps.os !== 'win32' ||
            !caps.interactiveSignIn ||
            !caps.features.alerts.available ||
            !caps.features['choose-folder'].available ||
            caps.features.mail.available ||
            caps.features['live-commands'].available ||
            caps.macDesktop
          )
            throw Error('Unexpected Windows permissions.');
          const log = join(
            home,
            'AppData',
            'Local',
            'Uuli',
            'Logs',
            'Diagnostics',
            'history.sqlite'
          );
          if (!existsSync(log)) throw Error('Windows diagnostics missing from the temporary home.');
          console.log('Smoke: Windows features, permissions and temporary diagnostics match.');
        } else {
          const diagnostics = `http://127.0.0.1:${port}/api/diagnostics`;
          const locked = await fetch(diagnostics);
          if (locked.status !== 401) throw Error('Diagnostics require the window key.');
          const result = await fetch(diagnostics, {
            method: 'POST',
            headers: { ...headers, 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'export', range: 'day' })
          });
          const saved = (await result.json()) as { ok?: boolean; file?: string; count?: number };
          if (
            !result.ok ||
            !saved.ok ||
            !saved.file ||
            !/^Uuli-diagnostics-[a-f0-9-]+\.zip$/.test(saved.file) ||
            !saved.count
          )
            throw Error('Diagnostic export failed.');
          const file = join(home, 'Downloads', saved.file);
          if (
            (statSync(file).mode & 0o777) !== 0o600 ||
            readFileSync(file).readUInt32LE(0) !== 0x04034b50
          )
            throw Error('Expected a private diagnostic ZIP.');
          console.log('Smoke: diagnostics required the window key and saved a local ZIP.');
        }
        return;
      }
      if (child.exitCode !== null) throw new Error(`The staged core exited (${child.exitCode})`);
    }
    throw new Error('The staged core never answered');
  } finally {
    // How the app asks the core to quit (apps/desktop/src-tauri/src/server.rs).
    const ask = WINDOWS ? 'its stdin closing' : 'SIGTERM';
    if (WINDOWS) child.stdin.end();
    else child.kill('SIGTERM');
    const quit = await new Promise((r) => {
      if (child.exitCode !== null) return r(true);
      child.once('exit', () => r(true));
      setTimeout(() => r(false), 10_000).unref();
    });
    if (!quit) {
      child.kill('SIGKILL');
      throw new Error(`The staged core ignored ${ask}`);
    }
    console.log(`Smoke: it quit on ${ask}.`);
    if (withPostgres) {
      // Postgres goes with it: its lock file is gone once it has shut down cleanly.
      const pid = join(home, 'postgres', 'data', 'postmaster.pid');
      for (let i = 0; i < 40 && existsSync(pid); i++) await new Promise((r) => setTimeout(r, 250));
      if (existsSync(pid)) throw new Error('Postgres outlived the staged core');
      console.log('Smoke: its Postgres stopped with it.');
    }
    rmSync(home, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  if (!process.argv.includes('--no-build')) run('npm', ['run', 'build', '-w', '@uuli/core']);
  rmSync(join(DESKTOP, 'stage'), { recursive: true, force: true });
  mkdirSync(STAGE, { recursive: true });
  const ws = workspaces();
  const copied = copyDependencies(ws);
  // Transformers and @uuli/models can require different versions. Prune the
  // nested copy too, or the installer contains libraries for every other OS.
  for (const dir of copied) if (basename(dir) === 'onnxruntime-node') pruneOnnx(stagePath(dir));
  pruneKoffi();
  for (const [name, dir] of ws) stageWorkspace(name, dir);
  stageCore();
  stageSharpStub();
  stageModels();
  stageLicenses();
  const withPostgres = stagePostgres();
  stageCalendarHelper();
  if (process.platform === 'darwin') {
    const bin = join(STAGE, 'bin', 'uuli-apps');
    mkdirSync(dirname(bin), { recursive: true });
    execFileSync(
      'swiftc',
      ['-O', '-target', 'arm64-apple-macos13.0', '-o', bin, join(DESKTOP, 'helpers', 'apps.swift')],
      { stdio: 'inherit' }
    );
  }
  stageScanHelper();
  stageCaptureHelpers();
  stageNode();
  console.log(
    `Staged the server in ${STAGE}: ${size(STAGE)}, ${copied.size} packages, ${ws.size} workspace packages.`
  );
  if (process.argv.includes('--smoke')) await smoke(withPostgres);
}
