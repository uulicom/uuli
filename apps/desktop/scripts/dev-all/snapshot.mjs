import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  lstatSync,
  writeFileSync,
  rmSync,
  renameSync
} from 'node:fs';
import { dirname, join } from 'node:path';
import { home, save, digest } from './state.mjs';

const git = (cwd, ...args) => execFileSync('git', args, { cwd, maxBuffer: 32 * 1024 * 1024 });
const split = (b) => b.toString().split('\0').filter(Boolean);
const rootFiles = ['package.json', 'package-lock.json', 'tsconfig.base.json', 'turbo.json'];
export function eligible(p) {
  return (
    (rootFiles.includes(p) || /^(apps|packages)\//.test(p)) &&
    !/(^|\/)(\.\.?|\.env[^/]*|\.npmrc|node_modules|target|\.svelte-kit|\.git|\.ssh|\.aws|\.codex|\.agents|stage|dev-assets)(\/|$)|^packages\/models\/assets\/|[\\:\r\n]|\.(key|p12|pem|sqlite3?|db|gguf|onnx)$/i.test(
      p
    )
  );
}
function listing(dir, added) {
  const paths = split(git(dir, 'ls-files', '-z', '--cached')).filter(eligible);
  for (const p of added) {
    if (!eligible(p) || !existsSync(join(dir, p))) throw Error('Invalid extra path ' + p);
    paths.push(p);
  }
  const entries = new Map();
  for (const p of [...new Set(paths)].sort()) {
    const f = join(dir, p);
    if (!existsSync(f)) continue;
    if (!lstatSync(f).isFile() || realpathSync(f) !== f) throw Error('Unexpected link ' + p);
    entries.set(p, readFileSync(f));
  }
  return entries;
}
function merged(common, overlay, root, linux, temp) {
  const result = new Map(common);
  const paths = split(git(linux, 'diff', 'HEAD', '--no-renames', '--name-only', '-z')).filter(
    eligible
  );
  const tracked = new Set(split(git(linux, 'ls-files', '-z', '--cached')));
  const additions = [...overlay.keys()].filter((p) => !tracked.has(p));
  for (const p of new Set([...paths, ...additions])) {
    if (additions.includes(p)) {
      if (common.has(p) && !common.get(p).equals(overlay.get(p)))
        throw Error('Conflicting new Linux file ' + p);
      result.set(p, overlay.get(p));
      continue;
    }
    const base = git(linux, 'show', 'HEAD:' + p);
    if (!overlay.has(p)) {
      if (common.has(p) && !common.get(p).equals(base))
        throw Error('Linux removed a changed file ' + p);
      result.delete(p);
      continue;
    }
    const theirs = overlay.get(p),
      ours = common.get(p);
    if (!ours) {
      if (!theirs.equals(base)) throw Error('Common source removed a modified Linux file ' + p);
      continue;
    }
    if (ours.equals(base)) {
      result.set(p, theirs);
      continue;
    }
    const files = [ours, base, theirs].map((b, i) => {
      const f = join(temp, 'merge' + i);
      writeFileSync(f, b);
      return f;
    });
    try {
      result.set(p, git(root, 'merge-file', '-p', ...files));
    } catch {
      throw Error('Resolve the Linux overlay conflict in ' + p);
    }
  }
  return result;
}
const hashes = (files) =>
  Object.fromEntries(
    [...files].sort(([a], [b]) => a.localeCompare(b, 'en')).map(([p, b]) => [p, digest(b)])
  );
export const archives = join(home, 'archives');
export function sources(root, extra, linux, linuxExtra, temp) {
  const common = listing(root, extra);
  if (!linux) {
    return common.has('apps/desktop/src-tauri/tauri.packages.conf.json')
      ? { common, linux: common }
      : { common };
  }
  // Each new feature worktree advances independently of the local Linux preview.
  const base = git(linux, 'rev-parse', 'HEAD').toString().trim();
  try {
    git(root, 'merge-base', '--is-ancestor', base, 'HEAD');
  } catch {
    throw Error('Linux preview must be based on an ancestor of this checkout');
  }
  return { common, linux: merged(common, listing(linux, linuxExtra), root, linux, temp) };
}

export function snapshot(root, extra, linux, linuxExtra) {
  mkdirSync(archives, { recursive: true, mode: 0o700 });
  const temp = mkdtempSync(join(archives, '.staging-'));
  try {
    const base = git(root, 'rev-parse', 'HEAD').toString().trim();
    const sets = sources(root, extra, linux, linuxExtra, temp);
    const manifests = Object.fromEntries(Object.entries(sets).map(([k, v]) => [k, hashes(v)]));
    const id = base.slice(0, 8) + '-' + digest(JSON.stringify(manifests)).slice(0, 10);
    const dest = join(archives, id);
    if (existsSync(dest)) return restore(id);
    const record = {
      id,
      base,
      overlay: linux ? digest(JSON.stringify(manifests.linux)).slice(0, 12) : null,
      assets: {}
    };
    for (const [k, files] of Object.entries(sets)) {
      const dir = join(temp, k);
      for (const [p, b] of files) {
        const f = join(dir, p);
        mkdirSync(dirname(f), { recursive: true });
        writeFileSync(f, b, { mode: 0o600 });
      }
      const manifest = { id, base, files: manifests[k] };
      save(join(dir, 'snapshot.json'), manifest);
      const tar = join(temp, k + '.tgz');
      execFileSync('tar', ['-czf', tar, '-C', dir, '.'], {
        env: { ...process.env, COPYFILE_DISABLE: '1' }
      });
      record.assets[k] = { sha: digest(readFileSync(tar)), manifest };
      rmSync(dir, { recursive: true });
    }
    save(join(temp, 'record.json'), record);
    for (let i = 0; i < 3; i++) rmSync(join(temp, 'merge' + i), { force: true });
    renameSync(temp, dest);
    return record;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
export function restore(id) {
  if (!/^[a-f0-9]{8}-[a-f0-9]{10}$/.test(id)) throw Error('Invalid snapshot ID');
  const dir = join(archives, id);
  const record = JSON.parse(readFileSync(join(dir, 'record.json'), 'utf8'));
  if (record.id !== id) throw Error('Incorrect snapshot');
  for (const [key, item] of Object.entries(record.assets)) {
    if (digest(readFileSync(join(dir, key + '.tgz'))) !== item.sha)
      throw Error('Archive changed since capture');
  }
  return record;
}
