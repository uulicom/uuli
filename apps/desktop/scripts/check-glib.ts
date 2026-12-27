import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';

// GHSA-wrw7-89jp-8q8g. Remove once both Linux graphs have moved past GLib 0.19.
type Crate = { name: string; version: string; manifest_path: string };

function* sources(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory() && entry.name !== 'target' && entry.name !== '.git')
      yield* sources(path);
    if (entry.isFile() && entry.name.endsWith('.rs')) yield path;
  }
}

export function checkIterator(crates: Crate[]) {
  if (!crates.some((c) => c.name === 'uuli')) throw Error('Missing desktop crate');
  const bindings = crates.filter((c) => c.name === 'glib');
  if (!bindings.length)
    throw Error('Missing GLib in the Linux dependency graph. Review this check.');
  if (!bindings.some((c) => /^0\.1[5-9]\./.test(c.version))) return;
  for (const crate of crates) {
    const root = dirname(crate.manifest_path);
    for (const file of sources(root)) {
      const path = relative(root, file).split(sep).join('/');
      // GLib defines, re-exports and tests these names in its own source.
      if (
        crate.name === 'glib' &&
        ['src/lib.rs', 'src/variant.rs', 'src/variant_iter.rs'].includes(path)
      )
        continue;
      const source = readFileSync(file, 'utf8');
      const match = /\b(?:array_iter_str|VariantStrIter)\b/.exec(source);
      if (match) {
        const line = source.slice(0, match.index).split('\n').length;
        throw Error(
          `${crate.name}@${crate.version} ${path}:${line} references ${match[0]} (GHSA-wrw7-89jp-8q8g)`
        );
      }
    }
  }
}

if (import.meta.main) {
  for (const arch of ['x86_64', 'aarch64']) {
    const target = `${arch}-unknown-linux-gnu`;
    const graph = JSON.parse(
      execFileSync(
        'cargo',
        ['metadata', '--format-version', '1', '--locked', '--filter-platform', target],
        {
          cwd: new URL('../src-tauri/', import.meta.url),
          encoding: 'utf8',
          maxBuffer: 32 * 1024 * 1024
        }
      )
    );
    checkIterator(graph.packages);
    console.log(`Checked ${graph.packages.length} packages for ${target}`);
  }
}
