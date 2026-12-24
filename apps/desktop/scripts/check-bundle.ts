// Checks what a release of Uuli carries, before anything is signed or published. Any problem
// fails the release, one line each.
//
//   node apps/desktop/scripts/check-bundle.ts --server apps/desktop/stage/server
//   node apps/desktop/scripts/check-bundle.ts --windows --server apps/desktop/stage/server
//   node apps/desktop/scripts/check-bundle.ts --app <Uuli.app> [--version x.y.z]
//
// What it refuses:
// - Any voice, audio or .safetensors file that packages/models/shipping.json does not list under
//   speechFiles with the same SHA-256.
// - Models not fetched by `npm run fetch-shipping -w @uuli/models` from the tag shipping.json names.
// - Pocket TTS programs for other systems.
// - Source maps, including compressed copies, and native debug symbols.
// - Secrets and data: .env files, certificates, keys and keychains (by name, and any file that
//   opens as a private key), a Postgres or PGlite data folder, anything from a Uuli home folder,
//   a .git folder, and a link that leads out of the bundle.
// - A release missing a piece it needs: the core, Postgres, each model, the helpers, the licences.
// With --app: also Node and the shell, and the version in Info.plist.
// Signatures are not checked here: scripts/sign.ts does that. Node built-ins only.
import { createHash } from 'node:crypto';
import { windowsModels } from './windows-models.ts';
import { SETUP_SCRIPT } from '../../core/src/lib/flow/setup-script.ts';
import { dictationFiles } from '../../../packages/models/src/dictation-files.ts';
import { intact } from '../../../packages/models/src/model-files.ts';
import { execFileSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync
} from 'node:fs';
import { basename, extname, join, relative, sep } from 'node:path';
import {
  SHIP_TARGET,
  WINDOWS_VOICE_TARGET,
  readManifest,
  sha256,
  type ShippingManifest
} from '../../../packages/models/scripts/shipping.ts';

const AUDIO = new Set([
  '.wav',
  '.mp3',
  '.m4a',
  '.aac',
  '.flac',
  '.ogg',
  '.opus',
  '.aif',
  '.aiff',
  '.caf'
]);
const KEYS =
  /\.(p12|pfx|p8|keychain|keychain-db|mobileprovision)$|^(id_rsa|id_ed25519|id_ecdsa|id_dsa)$/i;
const ENV = /^\.env(\..+)?$/;
const SYMBOLS = /\.map(?:\.(?:gz|br))?$|\.dSYM(?:\/|$)/i;
const ENV_OK = new Set(['.env.example', '.env.sample', '.env.template']);
const MODELS = 'packages/models/assets';

/** The pieces a release cannot go without, as paths under the server folder. */
export const NEEDED = [
  'apps/core/build/index.js',
  'node_modules/@uuli/models/runtime.json',
  `${MODELS}/runtime-packs`,
  'setup-clips/clips.json',
  'apps/core/mcp-bridge.mjs',
  `packages/postgres/assets/${SHIP_TARGET}/bin/postgres`,
  `packages/postgres/assets/${SHIP_TARGET}/bin/initdb`,
  `${MODELS}/pocket-tts/${SHIP_TARGET}/pocket-tts`,
  `${MODELS}/pocket-tts/voices/uuli.safetensors`,
  'bin/uuli-calendar',
  'bin/uuli-preview-inspect',
  'bin/uuli-read-scan',
  'licenses/LICENSE',
  'licenses/NOTICE'
];

/** Every file and link under `dir`, links not followed. */
function walk(dir: string): { files: string[]; links: string[] } {
  const files: string[] = [];
  const links: string[] = [];
  const todo = [dir];
  while (todo.length) {
    const here = todo.pop()!;
    for (const name of readdirSync(here)) {
      const path = join(here, name);
      const st = lstatSync(path);
      if (st.isSymbolicLink()) links.push(path);
      else if (st.isDirectory()) todo.push(path);
      else files.push(path);
    }
  }
  return { files: files.sort(), links: links.sort() };
}

/** Whether a file opens as a private key, whatever it is named. */
function opensAsPrivateKey(path: string): boolean {
  const head = Buffer.alloc(128);
  const fd = openSync(path, 'r');
  try {
    const read = readSync(fd, head, 0, head.length, 0);
    return /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(head.subarray(0, read).toString('latin1'));
  } finally {
    closeSync(fd);
  }
}

/** The problems with a staged server folder, one line each. None means it may ship. */
export async function checkServer(server: string, m: ShippingManifest): Promise<string[]> {
  const problems: string[] = [];
  if (!existsSync(server)) return [`no server folder at ${server}`];
  const root = realpathSync(server);
  const allowed = await checkSetupClips(root, problems);
  for (const dir of [
    'Xenova/bge-small-en-v1.5',
    'Xenova/multilingual-e5-small',
    'onnx-community',
    'uuli',
    'pocket-tts/model'
  ])
    if (existsSync(join(root, MODELS, dir))) problems.push('Bundled runtime model: ' + dir);

  problems.push(...(await checkPayload(root, m, SHIP_TARGET, allowed)));
  const stamp = join(root, MODELS, 'RELEASE.json');
  return [...problems, ...checkRelease(root, m, stamp)];
}

async function checkSetupClips(root: string, problems: string[]) {
  if (!existsSync(join(root, 'setup-clips/clips.json'))) {
    problems.push('Missing setup clip manifest');
    return new Set<string>();
  }
  const clips: Record<string, string> = JSON.parse(
    readFileSync(join(root, 'setup-clips/clips.json'), 'utf8')
  );
  const allowed = new Set(
    Object.values(SETUP_SCRIPT)
      .flat()
      .map((line) => createHash('sha256').update(line).digest('hex'))
  );
  for (const id of allowed) {
    const file = join(root, 'setup-clips', id + '.m4a');
    if (
      !existsSync(file) ||
      !/^[a-f0-9]{64}$/.test(clips[id] ?? '') ||
      (await sha256(file)) !== clips[id]
    )
      problems.push('Missing or altered setup clip ' + id);
  }
  return allowed;
}

export async function checkPayload(
  root: string,
  m: ShippingManifest,
  target: string,
  allowed = new Set<string>(),
  windows = false
) {
  const { files, links } = walk(root);
  const problems: string[] = [];
  const pins = windows ? windowsModels() : null;
  for (const link of links) {
    const rel = relative(root, link).split(sep).join('/');
    if (windows) {
      problems.push('Unexpected link in Windows installer: ' + rel);
      continue;
    }
    let target: string;
    try {
      target = realpathSync(link);
    } catch {
      problems.push(`a link that leads nowhere: ${rel}`);
      continue;
    }
    if (target !== root && !target.startsWith(root + sep))
      problems.push(`a link that leads out of the bundle: ${rel}`);
  }

  for (const file of files) {
    const rel = relative(root, file).split(sep).join('/');
    const parts = rel.split('/');
    const name = basename(file);
    const ext = extname(name).toLowerCase();

    if (pins && rel.startsWith(MODELS + '/')) {
      const name = rel.slice(MODELS.length + 1);
      const pin = pins.get(name);
      if (!pin) problems.push('Unexpected model file: ' + name);
      else if ((await sha256(file)) !== pin) problems.push('Changed Windows model file: ' + name);
      pins.delete(name);
    }

    const speech =
      AUDIO.has(ext) ||
      ext === '.safetensors' ||
      parts.slice(0, -1).includes('voices') ||
      /voice-testing/i.test(rel);
    if (
      speech &&
      !(rel === 'setup-clips/' + name && ext === '.m4a' && allowed.has(name.slice(0, -4)))
    ) {
      const want = rel.startsWith(MODELS + '/')
        ? m.speechFiles[rel.slice(MODELS.length + 1)]
        : undefined;
      if (!want) problems.push(`a voice or audio file that shipping.json does not list: ${rel}`);
      else if (!windows && (await sha256(file)) !== want)
        problems.push(`not the file shipping.json lists: ${rel}`);
    }

    if (
      SYMBOLS.test(rel) ||
      (rel.startsWith('apps/core/build/') &&
        ext === '.js' &&
        /sourceMappingURL\s*=\s*data:/i.test(readFileSync(file, 'utf8')))
    )
      problems.push(`private build symbols: ${rel}`);
    if (ENV.test(name) && !ENV_OK.has(name)) problems.push(`a .env file: ${rel}`);
    if (KEYS.test(name) || opensAsPrivateKey(file))
      problems.push(`a key, certificate or keychain: ${rel}`);
    if (name === 'PG_VERSION' || name === 'postmaster.pid')
      problems.push(`a database's data: ${rel}`);
    if (parts.includes('Application Support') || parts.includes('Uuli (dev)'))
      problems.push(`a file from a Uuli home folder: ${rel}`);
    if (parts.includes('.git')) problems.push(`a git folder: ${rel}`);
    if (
      rel.startsWith(`${MODELS}/pocket-tts/`) &&
      parts.length > 5 &&
      /^(darwin|linux|win32)-/.test(parts[4]) &&
      parts[4] !== target
    )
      problems.push(`a Pocket TTS program for another system: ${rel}`);
  }

  const evaluationModel = `${MODELS}/Xenova/multilingual-e5-base`;
  if (existsSync(join(root, evaluationModel)))
    problems.push(`an evaluation model: ${evaluationModel}`);

  if (pins) for (const file of pins.keys()) problems.push('Missing Windows model file: ' + file);
  if (
    !windows &&
    m.dictation &&
    !(await intact(join(root, MODELS, 'dictation', m.dictation), dictationFiles[m.dictation]))
  )
    problems.push('Missing or changed default dictation model.');
  for (const path of ['node_modules/@uuli/models/dev-assets', MODELS + '/uuli/decima']) {
    if (existsSync(join(root, path))) problems.push('Unexpected local model data: ' + path);
  }
  return problems;
}

export async function checkWindowsServer(
  server: string,
  arch = process.arch,
  beforeClips = false
): Promise<string[]> {
  if (!existsSync(server)) return ['Missing Windows server folder'];
  const root = realpathSync(server);
  const problems: string[] = [];
  // The native job stages Windows binaries before Mac's verified clips arrive.
  // Require the full clip set before signing and on the installed copy.
  if (beforeClips && existsSync(join(root, 'setup-clips')))
    problems.push('Unexpected setup clips in native stage');
  const allowed = beforeClips ? new Set<string>() : await checkSetupClips(root, problems);
  problems.push(...(await checkPayload(root, readManifest(), WINDOWS_VOICE_TARGET, allowed, true)));
  for (const piece of [
    'apps/core/build/index.js',
    'apps/core/mcp-bridge.mjs',
    'node_modules/@uuli/models/runtime.json',
    `node_modules/@koromix/koffi-win32-${arch}/package.json`,
    `node_modules/onnxruntime-node/bin/napi-v6/win32/${arch}/onnxruntime_binding.node`,
    `node_modules/onnxruntime-node/bin/napi-v6/win32/${arch}/onnxruntime.dll`,
    'licenses/LICENSE',
    'licenses/NOTICE'
  ])
    if (!existsSync(join(root, piece))) problems.push('missing: ' + piece);
  return problems;
}

function checkRelease(root: string, m: ShippingManifest, stamp: string) {
  const problems: string[] = [];
  if (!existsSync(stamp)) problems.push(`missing: ${MODELS}/RELEASE.json`);
  else {
    let r: { tag?: string; files?: string[] } = {};
    try {
      r = JSON.parse(readFileSync(stamp, 'utf8'));
    } catch {
      problems.push(`${MODELS}/RELEASE.json is not JSON`);
    }
    const got = [...(r.files ?? [])].sort();
    const want = m.assets.map((a) => a.name).sort();
    if (r.tag !== m.tag) problems.push(`the models are from ${r.tag}, not ${m.tag}`);
    for (const f of got) if (m.never.includes(f)) problems.push(`the models include ${f}`);
    if (got.join(',') !== want.join(','))
      problems.push(`the models were unpacked from ${got.join(', ')}, not ${want.join(', ')}`);
  }

  for (const piece of NEEDED)
    if (!existsSync(join(root, piece))) problems.push(`missing: ${piece}`);
  return problems;
}

/** The problems with the app around the server: its two programs and its version. */
export function checkApp(app: string, version?: string): string[] {
  const problems: string[] = [];
  const contents = join(app, 'Contents');
  const info = join(contents, 'Info.plist');
  if (!existsSync(info)) return ['missing: Contents/Info.plist'];
  const plist = (key: string) =>
    execFileSync('plutil', ['-extract', key, 'raw', '-o', '-', info], { encoding: 'utf8' }).trim();
  for (const name of ['node', plist('CFBundleExecutable')])
    if (!existsSync(join(contents, 'MacOS', name)))
      problems.push(`missing: Contents/MacOS/${name}`);
  for (const file of walk(contents).files) {
    const rel = relative(app, file).split(sep).join('/');
    if (!rel.startsWith('Contents/Resources/server/') && SYMBOLS.test(rel))
      problems.push(`private build symbols: ${rel}`);
  }
  const said = plist('CFBundleShortVersionString');
  if (version && said !== version) problems.push(`Info.plist says ${said}, not ${version}`);
  return problems;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const flag = (name: string) => {
    const at = args.indexOf(name);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const app = flag('--app');
  const server = app ? join(app, 'Contents', 'Resources', 'server') : flag('--server');
  if (!server) {
    console.error('check-bundle: give --server <dir> or --app <Uuli.app>');
    process.exit(1);
  }
  if (app && args.includes('--windows')) throw Error('Use --server with --windows.');
  const problems = args.includes('--windows')
    ? await checkWindowsServer(server, process.arch, args.includes('--before-clips'))
    : await checkServer(server, readManifest());
  if (app) problems.push(...checkApp(app, flag('--version')));
  if (problems.length) {
    for (const line of problems) console.error(`check-bundle: ${line}`);
    console.error(`check-bundle: ${problems.length} problems. This build must not ship.`);
    process.exit(1);
  }
  console.log(`check-bundle: ${server} holds nothing it must not carry, and nothing is missing.`);
}

if (import.meta.main) await main();
