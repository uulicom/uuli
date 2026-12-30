// The folder as it was before a command: an APFS clone (clonefileat) of every tracked and
// untracked file, leaving out what git ignores (node_modules, build output), so Undo of a command
// puts each file back. A clone shares the bytes until one side changes, so it costs only the
// names. What a command made, or what Undo replaces, is set aside, never deleted.
// docs/decisions/2026-12-07_uuli-writes-on-the-mac.md
import { createReadStream, existsSync, mkdirSync, renameSync } from 'node:fs';
import {
  lstat,
  opendir,
  readFile,
  readlink,
  writeFile,
  mkdir,
  copyFile,
  symlink
} from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { homedir } from 'node:os';
import { gitEnv } from '@uuli/funnel';
import { run } from '@uuli/platform';
import { readHome } from '../homes.ts';
import { changesDir, newId } from './journal.ts';
import { NOT_WALKED } from './scope.ts';

/** The most files a snapshot holds; a bigger folder has no command run in it. */
export const SNAPSHOT_MAX = 50_000;

/**
 * Reads NUL-separated paths on stdin and clones each from the first folder to the second with
 * clonefileat(2) (syscall 462 on macOS), never following a link. Prints how many it cloned. Perl
 * ships with macOS; one process clones the whole list.
 */
const CLONE = `use strict; use File::Path qw(make_path); use File::Basename qw(dirname);
my ($src, $dst) = @ARGV; local $/ = "\\0"; my %made; my $ok = 0;
while (my $f = <STDIN>) { chomp $f; next unless length $f;
  my $d = dirname("$dst/$f"); make_path($d) unless $made{$d}++;
  $ok++ if syscall(462, -2, "$src/$f", -2, "$dst/$f", 1) == 0; }
print "$ok\\n";`;

const snapsDir = () => join(changesDir(), 'snapshots');

/** Git with hooks, fsmonitor and the pager off, as the read tools run it. */
const SAFE = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '--no-pager'];

const skipped = new Set([...NOT_WALKED, '.svelte-kit', '.turbo', '.wrangler']);
// Keep the libuv queue short even on a checkout with many thousands of files.
async function batches(files: string[], inspect: (file: string) => Promise<void>) {
  for (let i = 0; i < files.length; i += 32) await Promise.all(files.slice(i, i + 32).map(inspect));
}

/** The files a snapshot covers, relative to `folder`: git's tracked and untracked, less ignored. */
export async function filesOf(folder: string): Promise<string[] | null> {
  if (process.platform === 'darwin' && existsSync(join(folder, '.git'))) {
    const r = await run(
      'git',
      [
        '-C',
        folder,
        ...SAFE,
        'ls-files',
        '-z',
        '--cached',
        '--others',
        '--exclude-standard',
        ...Array.from(skipped, (name) => '--exclude=' + name + '/')
      ],
      { env: gitEnv(readHome() ?? homedir()), timeoutMs: 20_000 }
    );
    if (!r.ok) return null;
    const all = [...new Set(r.stdout.split('\0').filter(Boolean))];
    const present = new Set<string>();
    await batches(all, async (f) => {
      try {
        const st = await lstat(join(folder, f));
        if (st.isFile() || st.isSymbolicLink()) present.add(f);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      }
    });
    return all.filter((f) => present.has(f));
  }
  const out: string[] = [];
  async function walk(dir: string) {
    for await (const e of await opendir(dir)) {
      if (out.length > SNAPSHOT_MAX) return;
      if (e.name.toLowerCase() === '.git' || (e.isDirectory() && skipped.has(e.name))) continue;
      const path = join(dir, e.name);
      if (e.isDirectory()) await walk(path);
      else if (e.isFile() || e.isSymbolicLink()) out.push(relative(folder, path));
    }
  }
  await walk(folder);
  return out;
}

export interface Snapshot {
  id: string;
  folder: string;
  files: number;
  ms: number;
}

/** Clones `files` of `src` into `dst`. True when every one was cloned. */
export async function cloneInto(src: string, dst: string, files: string[]): Promise<boolean> {
  mkdirSync(dst, { recursive: true, mode: 0o700 });
  const r =
    process.platform === 'darwin'
      ? await run('/usr/bin/perl', ['-e', CLONE, src, dst], {
          input: files.join('\0') + '\0',
          timeoutMs: 120_000
        })
      : { stdout: '', ok: false };
  const ok = Number.parseInt(r.stdout.trim(), 10);
  if (r.ok && ok === files.length) return true;
  // Not APFS, or perl missing: a plain copy of what the clone missed.
  for (const f of files) {
    const to = join(dst, f);
    if (await lstat(to).catch(() => null)) continue;
    try {
      await mkdir(dirname(to), { recursive: true });
      const from = join(src, f);
      if ((await lstat(from)).isSymbolicLink()) await symlink(await readlink(from), to);
      else await copyFile(from, to);
    } catch {
      return false;
    }
  }
  return true;
}

/** The folder as it is now, kept as a clone. Null when it is too big or could not be kept. */
export async function takeSnapshot(folder: string): Promise<Snapshot | null> {
  const t0 = performance.now();
  const files = await filesOf(folder);
  if (!files || files.length > SNAPSHOT_MAX) return null;
  const id = newId('k');
  const dst = join(snapsDir(), id);
  if (!(await cloneInto(folder, dst, files))) return null;
  await writeFile(join(snapsDir(), `${id}.json`), JSON.stringify({ folder, files }), {
    mode: 0o600
  });
  return { id, folder, files: files.length, ms: Math.round(performance.now() - t0) };
}

async function same(a: string, b: string): Promise<boolean> {
  try {
    const [x, y] = await Promise.all([lstat(a), lstat(b)]);
    if (x.isSymbolicLink() || y.isSymbolicLink())
      return (
        x.isSymbolicLink() && y.isSymbolicLink() && (await readlink(a)) === (await readlink(b))
      );
    if (!x.isFile() || !y.isFile() || x.size !== y.size) return false;
    if (x.mtimeMs === y.mtimeMs) return true;
    const left = createReadStream(a),
      right = createReadStream(b);
    try {
      // Start both reads together so each iterator handles open errors immediately.
      // A command or editor can remove either file after lstat.
      const l = left[Symbol.asyncIterator](),
        r = right[Symbol.asyncIterator]();
      while (true) {
        const [one, two] = await Promise.all([l.next(), r.next()]);
        if (one.done || two.done) return !!one.done && !!two.done;
        if (!one.value.equals(two.value)) return false;
      }
    } finally {
      left.destroy();
      right.destroy();
    }
  } catch {
    return false;
  }
}

async function kept(id: string): Promise<{ folder: string; files: string[] } | null> {
  try {
    return JSON.parse(await readFile(join(snapsDir(), `${id}.json`), 'utf8')) as {
      folder: string;
      files: string[];
    };
  } catch {
    return null;
  }
}

/** The files that differ between the snapshot and the folder now, made, changed or gone. */
export async function changedSince(id: string): Promise<string[] | null> {
  const k = await kept(id);
  if (!k) return null;
  const now = await filesOf(k.folder);
  if (!now) return null;
  const was = new Set(k.files);
  const out = new Set<string>();
  const before = join(snapsDir(), id);
  await batches(k.files, async (f) => {
    if (!(await same(join(before, f), join(k.folder, f)))) out.add(f);
  });
  for (const f of now) if (!was.has(f)) out.add(f);
  return [...out].sort();
}

/**
 * Puts the folder's files back as the snapshot has them. A file that differs is set aside first;
 * a file the command made is set aside; nothing is deleted. Answers the files it put back.
 */
export async function restoreSnapshot(id: string): Promise<string[] | null> {
  const k = await kept(id);
  if (!k) return null;
  const changed = await changedSince(id);
  if (!changed) return null;
  const aside = join(snapsDir(), `${id}-aside`);
  const was = new Set(k.files);
  for (const f of changed) {
    const place = join(k.folder, f);
    if (f.split(sep).includes('.git')) continue;
    if (await lstat(place).catch(() => null)) {
      const to = join(aside, f);
      mkdirSync(dirname(to), { recursive: true });
      renameSync(place, to);
    }
    if (was.has(f)) {
      mkdirSync(dirname(place), { recursive: true });
      const original = join(snapsDir(), id, f);
      if ((await lstat(original)).isSymbolicLink()) await symlink(await readlink(original), place);
      else await copyFile(original, place);
    }
  }
  return changed;
}
