// Only the builder needs the generated code. A maintainer can look up a frame offline.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync
} from 'node:fs';
import { linuxIdentity, pdbIdentity, verifyCodeView } from './native-symbols.ts';
import { SourceMap } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = fileURLToPath(new URL('..', import.meta.url));
const json = (file: string) => JSON.parse(readFileSync(file, 'utf8'));

function uuid(file: string) {
  const info = execFileSync('dwarfdump', ['--uuid', file], { encoding: 'utf8' });
  const id = /^UUID: ([A-F0-9-]{36}) \(arm64\)/i.exec(info)?.[1];
  if (!id) throw new Error('Missing arm64 UUID.');
  return id;
}

export function collectMaps(core: string, stage: string, out: string) {
  const files: Record<string, string> = {};
  const maps = join(core, '.svelte-kit', 'symbols');
  for (const side of ['client', 'server']) {
    const generated = globSync(side + '/**/*.js.map', { cwd: maps });
    if (!generated.length) throw new Error(`Missing ${side} source maps.`);
    for (const name of generated) {
      const map = name.replaceAll('\\', '/');
      const js = map.slice(0, -4);
      const original = readFileSync(join(core, '.svelte-kit', 'output', js));
      if (!original.equals(readFileSync(join(stage, js)))) {
        throw new Error(`Staged code differs from the mapped build of ${js}.`);
      }
      // SvelteKit gives many route entries the same filename.
      const key = js.startsWith('server/entries/') ? js.slice('server/'.length) : basename(js);
      const id = createHash('sha256').update(key).digest('hex').slice(0, 12);
      if (files[id]) throw new Error(`Ambiguous source map ID for ${js}.`);
      files[id] = map;
      mkdirSync(dirname(join(out, map)), { recursive: true });
      copyFileSync(join(maps, map), join(out, map));
    }
  }
  return files;
}

export function retainSymbols() {
  const tauri = join(desktop, 'src-tauri');
  const { version } = json(join(tauri, 'tauri.conf.json'));
  const target = join(tauri, 'target');
  const binary = join(target, 'aarch64-apple-darwin', 'release', 'uuli');
  let native: string | null = process.platform === 'darwin' ? uuid(binary) : null;
  const out = mkdtempSync(join(target, `symbols-${version}-`));
  if (native) {
    // Cargo's top-level dSYM can be a relative link into deps/.
    cpSync(binary + '.dSYM', join(out, 'uuli.dSYM'), { recursive: true, dereference: true });
    if (uuid(join(out, 'uuli.dSYM')) !== native) throw new Error('Wrong dSYM for this shell.');
  }
  if (process.env.UULI_KEEP_SYMBOLS === 'true' && process.platform !== 'darwin') {
    if (process.arch !== process.env.CPU) throw Error('Unexpected symbol architecture');
    if (process.platform === 'linux') {
      const exe = join(target, 'release/uuli');
      const debug = join(out, 'uuli.debug');
      copyFileSync(exe + '.debug', debug);
      native = linuxIdentity(exe, debug);
    } else if (process.platform === 'win32') {
      const release = join(target, process.env.TRIPLE!, 'release');
      const pdb = join(out, 'uuli.pdb');
      copyFileSync(join(release, 'uuli.pdb'), pdb);
      native = pdbIdentity(readFileSync(pdb));
      verifyCodeView(readFileSync(join(release, 'uuli.exe')), native);
    } else throw Error('Unsupported symbol platform');
  }
  const core = join(desktop, '..', 'core');
  const stage = join(desktop, 'stage', 'server', 'apps', 'core', 'build');
  const files = collectMaps(core, stage, out);
  const commit = process.env.UULI_BUILD_SHA ?? process.env.GITHUB_SHA ?? null;
  const build = process.env.UULI_TELEMETRY_BUILD ?? commit?.slice(0, 12) ?? 'local';
  writeFileSync(
    join(out, 'symbols.json'),
    JSON.stringify(
      { version, commit, build, native, platform: process.platform, cpu: process.arch, files },
      null,
      2
    )
  );
  return out;
}

export function lookup(dir: string, build: string, file: string, line: number, column: number) {
  const { commit, build: id, files } = json(join(dir, 'symbols.json'));
  if (build !== (id ?? commit?.slice(0, 12) ?? 'local')) throw new Error('Wrong build.');
  if (!/^[a-f0-9]{12}$/.test(file) || !files[file]) throw new Error('Unknown file.');
  if (![line, column].every((n) => Number.isSafeInteger(n) && n > 0)) {
    throw new Error('Line and column must be positive integers.');
  }
  const map = files[file];
  const entry = new SourceMap(json(join(dir, map))).findEntry(line - 1, column - 1);
  if (!('originalSource' in entry) || !entry.originalSource || entry.generatedLine !== line - 1) {
    throw new Error('No mapping at this position.');
  }
  const source = join('apps/core/.svelte-kit/output', dirname(map), entry.originalSource);
  return `${source}:${entry.originalLine + 1}:${entry.originalColumn + 1}`;
}

if (import.meta.main) {
  const [action, dir, build, file, line, column] = process.argv.slice(2);
  if (action === 'collect') console.log(retainSymbols());
  else if (action === 'lookup' && column)
    console.log(lookup(dir, build, file, Number(line), Number(column)));
  else throw new Error('Use collect or lookup <symbols> <build> <file> <line> <column>.');
}
