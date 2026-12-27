import { createHash } from 'node:crypto';
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { readHome } from './homes.ts';
import { expand, inside, roots, titlesOnlyAt, ordinaryWindowsName } from './live/scope.ts';
import { addable } from './live/write-scope.ts';
import { initializeEmptyRoot, changeProject } from './projects.ts';

async function stat(path: string) {
  return lstat(path).catch((e) => {
    if (e.code !== 'ENOENT') throw e;
    return undefined;
  });
}

const unsafe = { problem: 'Choose a local project folder without links, or use a new folder.' };
const occupied = {
  problem:
    'This folder has work in it. Make a first commit to include it in isolated chats, choose Direct checkout, or start in an empty folder.'
};

async function inspect(input: string, access: AccessChoice) {
  const home = readHome();
  if (
    !home ||
    (!isAbsolute(input) && !input.startsWith('~/')) ||
    input.length > 4096 ||
    /\p{C}/u.test(input) ||
    input.split(/[\\/]/).includes('..')
  )
    return unsafe;
  const dir = resolve(expand(input, home));
  const boundary = roots(access).find((r) => inside(r, dir));
  if (!boundary || dir === boundary) return unsafe;
  const root = addable(dir, access);
  if ((!root.ok && root.why !== 'missing') || titlesOnlyAt(dir, access)) return unsafe;

  // Walk back to the existing parent. Never follow a dangling link or initialize
  // inside someone else's repository. Check every missing component separately.
  const missing: string[] = [];
  let parent = dir;
  let info = await stat(parent);
  while (!info) {
    const check = addable(parent, access);
    if (check.ok || check.why !== 'missing' || dirname(parent) === parent) return unsafe;
    missing.unshift(parent);
    parent = dirname(parent);
    info = await stat(parent);
  }
  if (!info.isDirectory() || (await realpath(parent)) !== parent || !inside(boundary, parent))
    return unsafe;
  const marker = join(dir, '.git');
  const git = !missing.length && (await stat(marker));
  let branch = '';
  if (git) {
    // Linked worktrees and checkouts with history are never setup targets.
    if (git.isFile()) {
      const { commonDir } = await import('./live/worktree.ts');
      const common = commonDir(dir);
      return common && addable(dirname(common), access).ok ? { ready: true } : unsafe;
    }
    if (!git.isDirectory()) return unsafe;
    const head = join(marker, 'HEAD');
    const meta = await lstat(head);
    if (!meta.isFile() || meta.size > 1024) return unsafe;
    const text = (await readFile(head, 'utf8')).trim();
    if (/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(text)) return { ready: true };
    const ref = /^ref: refs\/heads\/(.+)$/.exec(text)?.[1];
    if (!ref || ref.includes('..') || /[\\:]/.test(ref)) return unsafe;
    for (const part of ['refs', 'refs/heads', 'objects']) {
      if (!(await lstat(join(marker, part))).isDirectory()) return unsafe;
    }
    if (
      (await readdir(join(marker, 'refs/heads'))).length ||
      (await stat(join(marker, 'packed-refs')))
    ) {
      const { inspectProjectGit } = await import('./live/worktree.ts');
      const commit = await inspectProjectGit(dir, marker, ['rev-parse', '--verify', 'HEAD']);
      return commit?.trim()
        ? { ready: true }
        : { problem: 'Check the current branch has a commit before starting isolated work.' };
    }
    if (
      !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(ref) ||
      /(?:\.|\.lock)$/.test(ref) ||
      (process.platform === 'win32' && !ordinaryWindowsName(ref)) ||
      (await stat(join(marker, 'index'))) ||
      (await stat(join(marker, 'index.lock'))) ||
      (await stat(join(marker, 'commondir')))
    )
      return occupied;
    const config = join(marker, 'config');
    const cfg = await lstat(config);
    if (
      !cfg.isFile() ||
      cfg.size > 8192 ||
      /repositoryformatversion\s*=\s*[^0\s]|\[extensions|\[include|worktree\s*=|bare\s*=\s*true/i.test(
        await readFile(config, 'utf8')
      )
    )
      return unsafe;
    branch = ref;
  }
  if (
    !missing.length &&
    (await readdir(dir)).some((name) => name !== '.git' && name !== '.DS_Store')
  )
    return occupied;
  for (let d = dirname(dir); d !== dirname(d); d = dirname(d)) {
    if (await stat(join(d, '.git')))
      return {
        problem: 'This is inside a Git project. Choose its top folder or a new folder outside it.'
      };
    if (d === boundary) break;
  }
  const kind = branch ? 'commit' : missing.length ? 'create' : 'initialize';
  const revision = createHash('sha256')
    .update(
      JSON.stringify([dir, kind, branch, parent, info.dev, info.ino, info.ctimeMs, git && git.ino])
    )
    .digest('hex');
  return { kind, dir, branch, revision, missing };
}

// Build the empty history away from the selected folder. Git never reads the
// user's config, index or hooks. Publish an unborn branch last, create-only.
async function install(dir: string, branch: string, source: string) {
  const dest = join(dir, '.git');
  if (!branch) {
    await cp(source, dest, { recursive: true, force: false, errorOnExist: true });
    return;
  }
  for (const prefix of await readdir(join(source, 'objects'))) {
    if (!/^[a-f0-9]{2}$/.test(prefix)) continue;
    const bucket = join(dest, 'objects', prefix);
    if ((await realpath(dirname(bucket))) !== dirname(bucket)) throw Error();
    if (!(await stat(bucket))) await mkdir(bucket, { mode: 0o700 });
    if ((await realpath(bucket)) !== bucket) throw Error();
    for (const object of await readdir(join(source, 'objects', prefix))) {
      const bytes = await readFile(join(source, 'objects', prefix, object));
      const destObject = join(bucket, object);
      const prior = await stat(destObject);
      if (!prior) await writeFile(destObject, bytes, { flag: 'wx', mode: 0o444 });
      else if (
        !prior.isFile() ||
        prior.size !== bytes.length ||
        !(await readFile(destObject)).equals(bytes)
      )
        throw Error();
    }
  }
  const heads = join(dest, 'refs/heads');
  if (
    (await realpath(heads)) !== heads ||
    (await readFile(join(dest, 'HEAD'), 'utf8')).trim() !== 'ref: refs/heads/' + branch
  )
    throw Error();
  await writeFile(join(heads, branch), await readFile(join(source, 'refs/heads/main')), {
    flag: 'wx'
  });
}

export async function startProject(input: unknown, revision?: unknown) {
  if (typeof input !== 'string') return unsafe;
  const mem = await memory();
  const review = async () => {
    const access = await mem.getSetting<AccessChoice>('access');
    if (!access?.liveReads || !access.liveWrites || access.privateMode)
      return { problem: 'Allow file reading and changes in Settings before setting up a project.' };
    return inspect(input, access);
  };
  try {
    const plan = await review();
    if (revision === undefined) {
      if (!('revision' in plan)) return plan;
      return { kind: plan.kind, revision: plan.revision };
    }
    const changed = { problem: 'The folder changed. Save again to review its current state.' };
    if (!('revision' in plan) || plan.revision !== revision) return changed;
    const scratch = await mkdtemp(join(tmpdir(), 'uuli-project-'));
    try {
      await initializeEmptyRoot(scratch);
      const fresh = await review();
      if (!('revision' in fresh) || fresh.revision !== revision) return changed;
      for (const path of plan.missing) {
        if ((await realpath(dirname(path))) !== dirname(path)) return changed;
        await mkdir(path, { mode: 0o700 });
      }
      if ((await realpath(plan.dir)) !== plan.dir) return changed;
      await install(plan.dir, plan.branch, join(scratch, '.git'));
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
    await changeProject({ action: 'import', paths: [plan.dir] });
    return { ready: true };
  } catch {
    return {
      problem: 'Couldn’t set up this project. Check folder access and Git, then try again.'
    };
  }
}
