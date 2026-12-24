// Build an offline native preview on the target architecture. This never runs
// the release, signing or updater jobs. Only the staged payload gets public modes.
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync } from 'node:fs';
import { join, basename, dirname } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { runtimePacks } from '../../../packages/models/src/runtime.ts';
import { readManifest, sha256 } from '../../../packages/models/scripts/shipping.ts';
import { checkPayload } from './check-bundle.ts';

const target = 'linux-' + process.arch;
const program = 'pocket-tts/' + target + '/pocket-tts';
const config = ['--config', 'src-tauri/tauri.packages.conf.json'];

export async function verifyPreview(server: string) {
  const manifest = readManifest();
  const problems = await checkPayload(server, manifest, target);
  const assets = join(server, 'packages/models/assets');
  for (const name of [
    'apps/core/build/index.js',
    'apps/core/mcp-bridge.mjs',
    'licenses/LICENSE',
    'licenses/NOTICE',
    'node_modules/@uuli/models/runtime.json',
    'node_modules/koffi/package.json',
    'node_modules/@koromix/koffi-' + target + '/package.json',
    'packages/models/assets/' + program,
    'packages/models/assets/pocket-tts/voices/uuli.safetensors'
  ])
    if (!existsSync(join(server, name))) problems.push('Missing ' + name);

  // The preview embeds the approved runtime files. It has no pack downloader or setup clips.
  for (const name of ['english', 'search', 'reactions', 'dictation', 'voice'] as const) {
    for (const file of runtimePacks[name].files) {
      if (!/^(Xenova|uuli|onnx-community|pocket-tts)\//.test(file.path)) continue;
      const path = join(assets, file.path);
      if (!existsSync(path) || (await sha256(path)) !== file.sha256)
        problems.push('Missing or changed model file ' + file.path);
    }
  }
  if (problems.length) throw Error(problems.join('\n'));
}

// cpSync preserves the builder's modes, including 0600. Tauri uses these for
// files owned by root in the RPM, which would leave users unable to start Uuli.
export function packageModes(stage: string) {
  const executable = new Set(['node', 'server/packages/models/assets/' + program]);
  const visit = (name: string) => {
    const path = join(stage, name);
    const stat = lstatSync(path);
    if (stat.isDirectory()) {
      chmodSync(path, 0o755);
      for (const child of readdirSync(path)) visit(join(name, child));
    } else if (stat.isFile() && stat.nlink === 1) {
      chmodSync(path, executable.has(name) ? 0o755 : 0o644);
    } else throw Error('Unexpected link or special file in Linux stage: ' + name);
  };
  visit('');
}

export async function installer(version: string, packages: string[]) {
  if (!/^\d+\.\d+\.\d+$/.test(version) || !packages.length) throw Error('Invalid Linux build');
  const cases = [];
  for (const path of packages) {
    const file = basename(path);
    if (
      ![
        `Uuli_${version}_amd64.deb`,
        `Uuli_${version}_arm64.deb`,
        `Uuli-${version}-1.x86_64.rpm`,
        `Uuli-${version}-1.aarch64.rpm`
      ].includes(file) ||
      !lstatSync(path).isFile()
    )
      throw Error('Unexpected Linux package');
    cases.push('  ' + file + ') expected=' + (await sha256(path)) + ' ;;');
  }
  return readFileSync(join(import.meta.dirname, 'install-linux.sh'), 'utf8')
    .replace('@VERSION@', version)
    .replace('@DIGESTS@', cases.join('\n'));
}

if (import.meta.main) {
  if (process.platform !== 'linux' || !['arm64', 'x64'].includes(process.arch))
    throw Error('Build the Linux preview on ARM64 or x64 Linux.');
  const formats = process.argv[2] ?? 'rpm,deb';
  if (!['rpm', 'deb', 'rpm,deb'].includes(formats)) throw Error('Choose rpm, deb or rpm,deb.');
  const options = { cwd: join(import.meta.dirname, '..'), stdio: 'inherit' } as const;
  // The server build, smoke test and packager never receive the shell credential.
  const compileEnv = { ...process.env };
  delete process.env.UULI_TELEMETRY_BUILD_TOKEN;
  const stage = join(options.cwd, 'stage');
  execFileSync(process.execPath, ['scripts/stage.ts', '--smoke'], options);
  await verifyPreview(join(stage, 'server'));
  // RPM also preserves the mode of each source icon. Use private build
  // copies, so a restricted checkout never makes the menu icon unreadable.
  mkdirSync(join(stage, 'icons'));
  for (const name of ['32x32.png', '128x128.png', '128x128@2x.png', 'icon.png'])
    copyFileSync(join(options.cwd, 'src-tauri/icons', name), join(stage, 'icons', name));
  packageModes(stage);
  process.umask(0o022);
  execFileSync('tauri', ['build', '--no-bundle', ...config], { ...options, env: compileEnv });
  const binary = join(
    process.env.CARGO_TARGET_DIR || join(options.cwd, 'src-tauri/target'),
    'release/uuli'
  );
  if (!lstatSync(binary).isFile()) throw Error('Linux desktop executable missing');
  if (process.env.UULI_KEEP_SYMBOLS === 'true') {
    execFileSync('objcopy', ['--only-keep-debug', binary, binary + '.debug'], options);
    execFileSync('strip', ['--strip-all', binary], options);
  }
  chmodSync(binary, 0o755);
  execFileSync('tauri', ['bundle', '--bundles', formats, ...config], options);
  const version = JSON.parse(readFileSync(join(options.cwd, config[1]), 'utf8')).version;
  const bundle = join(dirname(binary), 'bundle');
  const packages = formats
    .split(',')
    .map((format) =>
      join(
        bundle,
        format,
        format === 'rpm'
          ? `Uuli-${version}-1.${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}.rpm`
          : `Uuli_${version}_${process.arch === 'arm64' ? 'arm64' : 'amd64'}.deb`
      )
    );
  const script = await installer(version, packages);
  for (const file of packages)
    writeFileSync(join(dirname(file), 'install-uuli.sh'), script, { mode: 0o755 });
}
