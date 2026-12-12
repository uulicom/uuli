// What a repo is made of, by name only: languages from tracked file
// extensions, and dependency names from package.json, Cargo.toml,
// pyproject.toml and go.mod. Never versions, scripts or code.
import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { cloudOnly } from '@uuli/platform';

const LANGUAGES: [string, string][] = [
  ['TypeScript', 'ts tsx mts cts'],
  ['JavaScript', 'js jsx mjs cjs'],
  ['Svelte', 'svelte'],
  ['Vue', 'vue'],
  ['Python', 'py ipynb'],
  ['Rust', 'rs'],
  ['Go', 'go'],
  ['Swift', 'swift'],
  ['Kotlin', 'kt kts'],
  ['Java', 'java'],
  ['C', 'c h'],
  ['C++', 'cpp cc cxx hpp hh'],
  ['C#', 'cs'],
  ['Objective-C', 'm mm'],
  ['Ruby', 'rb'],
  ['PHP', 'php'],
  ['Elixir', 'ex exs'],
  ['Dart', 'dart'],
  ['Scala', 'scala'],
  ['Haskell', 'hs'],
  ['Lua', 'lua'],
  ['R', 'r'],
  ['Julia', 'jl'],
  ['Zig', 'zig'],
  ['Shell', 'sh bash zsh fish'],
  ['SQL', 'sql'],
  ['HTML', 'html htm'],
  ['CSS', 'css scss sass less'],
  ['Markdown', 'md mdx'],
  ['OpenSCAD', 'scad'],
  ['G-code', 'gcode'],
  ['Arduino', 'ino'],
  ['Terraform', 'tf'],
  ['Solidity', 'sol']
];
const LANGUAGE_OF = new Map<string, string>();
for (const [lang, exts] of LANGUAGES) for (const e of exts.split(' ')) LANGUAGE_OF.set(e, lang);

/** Files per language from `git ls-files` output, most first. Unknown extensions are left out. */
export function languageCounts(files: string[]): Record<string, number> {
  const counts = new Map<string, number>();
  for (const f of files) {
    const name = basename(f);
    const dot = name.lastIndexOf('.');
    if (dot <= 0) continue;
    const lang = LANGUAGE_OF.get(name.slice(dot + 1).toLowerCase());
    if (lang) counts.set(lang, (counts.get(lang) ?? 0) + 1);
  }
  return Object.fromEntries([...counts].sort((a, b) => b[1] - a[1]));
}

const MANIFESTS = new Set(['package.json', 'Cargo.toml', 'pyproject.toml', 'go.mod']);
const SKIP_PATH = /(^|\/)(node_modules|vendor|third_party|dist|build|target|\.venv|venv)\//;

/** Manifest paths among tracked files, shallowest first, at most `cap`. */
export function manifestPaths(files: string[], cap = 25): string[] {
  return files
    .filter((f) => MANIFESTS.has(basename(f)) && !SKIP_PATH.test(f))
    .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))
    .slice(0, cap);
}

export function packageJsonDeps(text: string): { name: string | null; deps: string[] } {
  try {
    const j = JSON.parse(text) as Record<string, unknown>;
    const deps: string[] = [];
    for (const k of [
      'dependencies',
      'devDependencies',
      'peerDependencies',
      'optionalDependencies'
    ]) {
      const v = j[k];
      if (v && typeof v === 'object') deps.push(...Object.keys(v));
    }
    return { name: typeof j.name === 'string' ? j.name : null, deps };
  } catch {
    return { name: null, deps: [] };
  }
}

/** Dependency names from the dependency tables of a Cargo.toml. */
export function cargoDeps(text: string): { name: string | null; deps: string[] } {
  const deps: string[] = [];
  let name: string | null = null;
  let section = '';
  for (const raw of text.split('\n')) {
    const line = raw.replace(/#.*$/, '').trim();
    const header = /^\[([^\]]+)\]$/.exec(line);
    if (header) {
      section = header[1].trim();
      const table = /^(?:.*\.)?(?:dev-|build-)?dependencies\.([A-Za-z0-9_-]+)$/.exec(section);
      if (table) deps.push(table[1]);
      continue;
    }
    const kv = /^([A-Za-z0-9_-]+)\s*=/.exec(line);
    if (!kv) continue;
    if (section === 'package' && kv[1] === 'name') {
      name = /=\s*"([^"]+)"/.exec(line)?.[1] ?? null;
    } else if (/(?:^|\.)(?:dev-|build-)?dependencies$/.test(section)) deps.push(kv[1]);
  }
  return { name, deps };
}

/** "requests>=2.0; python_version<'3.12'" gives "requests". */
function pep508Name(spec: string): string | null {
  const m = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(spec);
  return m ? m[1] : null;
}

/** Names from [project] dependencies, optional dependencies and Poetry's tables. */
export function pyprojectDeps(text: string): { name: string | null; deps: string[] } {
  const deps: string[] = [];
  let name: string | null = null;
  let section = '';
  let inArray = false;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/#.*$/, '').trim();
    if (inArray) {
      for (const m of line.matchAll(/"([^"]+)"|'([^']+)'/g)) {
        const n = pep508Name(m[1] ?? m[2]);
        if (n) deps.push(n);
      }
      if (line.includes(']')) inArray = false;
      continue;
    }
    const header = /^\[([^\]]+)\]$/.exec(line);
    if (header) {
      section = header[1].trim();
      continue;
    }
    const kv = /^([A-Za-z0-9_.-]+)\s*=\s*(.*)$/.exec(line);
    if (!kv) continue;
    const [, key, value] = kv;
    if (section === 'project' && key === 'name') name = /"([^"]+)"/.exec(value)?.[1] ?? null;
    const isList =
      (section === 'project' && key === 'dependencies') ||
      section === 'project.optional-dependencies' ||
      section === 'dependency-groups';
    if (isList && value.startsWith('[')) {
      for (const m of value.matchAll(/"([^"]+)"|'([^']+)'/g)) {
        const n = pep508Name(m[1] ?? m[2]);
        if (n) deps.push(n);
      }
      inArray = !value.includes(']');
    } else if (/^tool\.poetry\.(?:dev-)?(?:group\.[^.]+\.)?dependencies$/.test(section)) {
      if (key.toLowerCase() !== 'python') deps.push(key);
    }
  }
  return { name, deps };
}

/** Module paths from go.mod's require lines, as their last path part. */
export function goModDeps(text: string): { name: string | null; deps: string[] } {
  const deps: string[] = [];
  let name: string | null = null;
  let inBlock = false;
  const add = (spec: string) => {
    const path = spec.trim().split(/\s+/)[0];
    if (!path || path.startsWith('//')) return;
    const parts = path.split('/').filter((p) => !/^v\d+$/.test(p));
    deps.push(parts[parts.length - 1] ?? path);
  };
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\/\/.*$/, '').trim();
    if (inBlock) {
      if (line === ')') inBlock = false;
      else if (line) add(line);
      continue;
    }
    const mod = /^module\s+(\S+)/.exec(line);
    if (mod) name = mod[1].split('/').pop() ?? null;
    if (/^require\s*\($/.test(line)) inBlock = true;
    else {
      const one = /^require\s+(.+)$/.exec(line);
      if (one) add(one[1]);
    }
  }
  return { name, deps };
}

/**
 * Every dependency name across a repo's manifests, without the repo's own packages. A manifest
 * kept online only (a repo inside OneDrive) is never opened, since opening it downloads it;
 * `skipped` counts those. `checkFailed` says the cloud check itself could not run, so `skipped`
 * is every manifest, unlooked at. Tests pass their own `findCloudOnly`.
 */
export async function repoDependencies(
  repo: string,
  manifests: string[],
  findCloudOnly: typeof cloudOnly = cloudOnly
): Promise<{ deps: string[]; skipped: number; checkFailed: boolean }> {
  const own = new Set<string>();
  const all: string[] = [];
  const online = await findCloudOnly(manifests.map((rel) => join(repo, rel)));
  const skipped = manifests.filter((rel) => online.has(join(repo, rel))).length;
  for (const rel of manifests) {
    if (online.has(join(repo, rel))) continue;
    const text = await readFile(join(repo, rel), 'utf8').catch(() => '');
    if (!text || text.length > 1_000_000) continue;
    const file = basename(rel);
    const r =
      file === 'package.json'
        ? packageJsonDeps(text)
        : file === 'Cargo.toml'
          ? cargoDeps(text)
          : file === 'pyproject.toml'
            ? pyprojectDeps(text)
            : goModDeps(text);
    if (r.name) own.add(r.name);
    all.push(...r.deps);
  }
  return {
    deps: [...new Set(all.filter((d) => !own.has(d) && !d.startsWith('workspace:')))],
    skipped,
    checkFailed: online.failed === true
  };
}
