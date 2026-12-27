import { createHash, createHmac, randomBytes } from 'node:crypto';
import {
  linkSync,
  unlinkSync,
  constants,
  closeSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync
} from 'node:fs';
import { dirname, join } from 'node:path';
import type { DiffPage, DiffDetail, DiffScope, RevertPreview } from '../../chats/diff-types.ts';
import { record } from '../diagnostics.ts';
import { rowsFor, type CheckpointRow } from './checkpoints.ts';
import {
  CheckpointError,
  capture,
  checkpointSpace,
  loadBytes,
  requireState,
  stored,
  type Space,
  type Shot,
  type Entries
} from './checkpoint-space.ts';
import {
  changedFiles,
  describe,
  inspectFile,
  sameEntry,
  type ImagePreview
} from './checkpoint-diff.ts';
import { commandsRunning } from './guard.ts';
import { changesDir, hashOf, newId } from './journal.ts';
import { validRef } from './repo.ts';

const macKey = randomBytes(32);
function approval(fields: unknown) {
  return createHmac('sha256', macKey).update(JSON.stringify(fields)).digest('hex');
}

async function context(chat: string, member?: string) {
  const { remoteHost } = await import('../hosts/ssh-transport.ts');
  requireState(!(await remoteHost(chat)), 'Switch to this computer for local file actions.');
  const space = await checkpointSpace(chat, member);
  requireState(space, 'Open a project with file access enabled to review changes.');
  return space;
}

async function source(space: Space, scope: DiffScope, rows: CheckpointRow[], turnId?: string) {
  let base: string | null = null;
  let index: Entries | undefined;
  if (scope === 'turn') {
    const row = rows.find((r) => r.turnId === turnId);
    requireState(row, 'This turn has no checkpoint in the current checkout.');
    return {
      before: await stored(space, row.beforeTree),
      after: await stored(space, row.afterTree),
      index,
      base
    };
  }
  const empty: Shot = { tree: '', entries: new Map() };
  const { git, tree } = space;
  if (!git) return { before: empty, after: empty, index, base };
  let ref = await git.revision('HEAD');
  if (scope === 'branch') {
    const names = [
      ...(tree?.baseRef && validRef(tree.baseRef) ? ['refs/heads/' + tree.baseRef] : []),
      ...(tree?.base === 'main' ? ['refs/remotes/origin/main'] : []),
      'refs/heads/main',
      'refs/remotes/origin/main',
      'refs/heads/master'
    ];
    ref = undefined;
    for (const name of names) {
      ref = await git.revision(name);
      if (ref) {
        base = name.replace(/^refs\/(heads|remotes)\//, '');
        break;
      }
    }
    if (!ref && tree?.initial) {
      ref = tree.initial;
      base = 'Initial commit';
    }
    requireState(ref, 'There is no local base branch for this checkout.');
  } else index = await git.index();
  const before = ref ? await stored(space, ref) : empty;
  const after = await capture(space);
  return { before, after, index, base };
}

type Query = {
  member?: string;
  scope: DiffScope;
  turnId?: string;
  offset?: number;
  focus?: string;
  path?: string;
  revision?: string;
};

// Cache only immutable object IDs for recently listed files. A detail request
// still checks the live checkout, path and access. Mutations never use this.
type Listed = {
  chat: string;
  stamp: string;
  scope: DiffScope;
  path: string;
  expires: number;
  before: Shot;
  after: Shot;
};
const listed = new Map<string, Listed>();
function select(shot: Shot, path: string): Shot {
  const entry = shot.entries.get(path);
  return { tree: shot.tree, entries: new Map(entry ? [[path, entry]] : []) };
}
function token(scope: DiffScope, turnId: string | undefined, revision: string) {
  return approval([scope, scope === 'turn' ? turnId : null, revision]);
}
export async function reviewDiff(
  chat: string,
  query: Query,
  options?: { expected: Space; permitted: (name: string) => boolean; preview?: ImagePreview }
): Promise<DiffPage | DiffDetail> {
  const { remoteHost } = await import('../hosts/ssh-transport.ts');
  const host = await remoteHost(chat);
  if (host) requireState(!options);
  if (host) return (await import('../hosts/remote-diff.ts')).remoteDiff(chat, host, query);
  requireState(!query.member || query.scope !== 'turn');
  requireState(!options || !query.member);
  const root = await context(chat, query.member);
  if (options) {
    const { expected } = options;
    requireState(
      expected.current() &&
        expected.folder === root.folder &&
        expected.stamp === root.stamp &&
        expected.active?.id === root.active?.id
    );
  }
  const space = options
    ? { ...root, allowed: (name: string) => options.permitted(name) && root.allowed(name) }
    : root;
  const { path, revision, scope, turnId } = query;
  const hit = revision && listed.get(revision);
  if (
    path &&
    hit &&
    hit.expires > Date.now() &&
    hit.chat === chat &&
    hit.stamp === space.stamp &&
    hit.scope === scope &&
    hit.path === path
  ) {
    requireState(space.current() && space.allowed(path));
    return (
      await inspectFile(space, path, hit.before, hit.after, undefined, true, options?.preview)
    ).view;
  }
  const rows = await rowsFor(space);
  const { before, after, index, base } = await source(space, scope, rows, turnId);
  if (path) {
    requireState(space.allowed(path) && changedFiles(before, after, index).includes(path));
    const { file, view } = await inspectFile(
      space,
      path,
      before,
      after,
      index,
      true,
      options?.preview
    );
    requireState(!revision || revision === token(scope, turnId, file.revision));
    return view;
  }
  const page = await describe(space, before, after, index);
  // A change card can point beyond page one. Keep that file first across
  // pages without changing the set of files eligible for review.
  if (query.focus) {
    const index = page.files.findIndex((file) => file.path === query.focus);
    if (index > 0) page.files.unshift(...page.files.splice(index, 1));
  }
  const start = query.offset ?? 0;
  const files = page.files.slice(start, start + 100).map((file) => {
    const revision = token(scope, turnId, file.revision);
    if (scope !== 'turn') {
      const path = file.path;
      if (listed.size >= 1000) listed.delete(listed.keys().next().value!);
      listed.set(revision, {
        chat,
        stamp: space.stamp,
        path,
        scope,
        expires: Date.now() + 300_000,
        before: select(before, path),
        after: select(after, path)
      });
    }
    return { ...file, revision };
  });
  const turns = rows.map(({ turnId, createdAt, added, removed, filesChanged }) => ({
    turnId,
    createdAt,
    added,
    removed,
    filesChanged
  }));
  return {
    ...page,
    files,
    base,
    git: !!space.git,
    turns,
    ...(scope !== 'turn' && space.members ? { members: space.members } : {})
  };
}

function disk(space: Space, file: string) {
  requireState(space.allowed(file));
  const path = join(space.folder, file);
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (!st) return;
  const fd = openSync(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  );
  try {
    const info = fstatSync(fd);
    requireState(
      info.dev === st.dev &&
        info.ino === st.ino &&
        info.isFile() &&
        info.nlink === 1 &&
        info.size <= 64 * 1024 * 1024
    );
    const bytes = readFileSync(fd);
    const oid = space.git
      ? createHash('sha1')
          .update('blob ' + bytes.length + '\0')
          .update(bytes)
          .digest('hex')
      : hashOf(bytes);
    return { oid, mode: process.platform !== 'win32' && info.mode & 0o111 ? '100755' : '100644' };
  } finally {
    closeSync(fd);
  }
}

const busy = new Set<string>();
async function idle(space: Space) {
  const { waiting } = await import('../chats.ts');
  const latest = await context(space.chat, space.member);
  requireState(latest.writable, 'Start a work session in this chat before changing files.');
  requireState(
    space.current() &&
      latest.stamp === space.stamp &&
      !waiting(space.chat).thinking &&
      !commandsRunning(space.folder),
    'Finish active work in this checkout before changing files.'
  );
}

async function exclusive<T>(
  space: Space,
  action: 'stage' | 'unstage' | 'discard' | 'revert',
  fn: () => Promise<T>
) {
  requireState(!busy.has(space.folder), 'Another change is in progress.');
  busy.add(space.folder);
  try {
    await idle(space);
    const result = await fn();
    record('chat.checkpoint', { action, outcome: 'done' });
    return result;
  } catch (error) {
    record('chat.checkpoint', { action, outcome: 'failed' }, 'warn');
    throw error;
  } finally {
    busy.delete(space.folder);
  }
}

// A linked client rechecks access before writing and the connection again under the index lock.
type ClientGuard = { verify: () => Promise<void>; active: () => boolean };
type Restore = {
  path: string;
  current: ReturnType<typeof disk>;
  bytes: Buffer | null;
  mode?: string;
};
// Preflight all files before the first move. Never overwrite a path that a
// concurrent editor created, even between setting aside and restoring it.
async function restore(space: Space, files: Restore[], guard?: ClientGuard) {
  await idle(space);
  await guard?.verify();
  if (guard) requireState(guard.active());
  const aside = join(changesDir(), 'set-aside', newId('r'));
  const done: { file: Restore; backup?: string; created?: ReturnType<typeof disk> }[] = [];
  const current = (f: Restore) => requireState(sameEntry(disk(space, f.path), f.current));
  for (const file of files) current(file);
  try {
    for (const file of files) {
      current(file);
      const path = join(space.folder, file.path);
      const step: (typeof done)[number] = { file };
      if (file.current) {
        const dest = join(aside, file.path);
        mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
        renameSync(path, dest);
        step.backup = dest;
      }
      done.push(step);
      if (file.bytes) {
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
        requireState(space.allowed(file.path));
        // Publish complete bytes only. Linking fails if a writer arrived first.
        const tmp = join(dirname(path), newId('restore'));
        const fd = openSync(tmp, 'wx', file.mode === '100755' ? 0o700 : 0o600);
        try {
          writeFileSync(fd, file.bytes);
          linkSync(tmp, path);
        } finally {
          closeSync(fd);
          unlinkSync(tmp);
        }
        step.created = disk(space, file.path);
      }
    }
  } catch {
    let recovered = true;
    for (const { file, backup, created } of done.reverse()) {
      try {
        const path = join(space.folder, file.path);
        requireState(space.current() && sameEntry(disk(space, file.path), created));
        if (created) {
          // Preserve even the restored version in case of an editor race.
          const dest = join(aside + '-rollback', file.path);
          mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
          renameSync(path, dest);
        }
        if (backup) linkSync(backup, path);
        if (backup) unlinkSync(backup);
      } catch {
        recovered = false;
      }
    }
    throw new CheckpointError(
      recovered
        ? 'Uuli stopped the restore. Your original files are in place.'
        : 'Uuli stopped the restore. Check the affected files. Any displaced originals are in ' +
            aside +
            '.'
    );
  }
  return done.some((step) => step.backup) ? { ok: true, setAside: aside } : { ok: true };
}

export async function changeDiff(
  chat: string,
  action: 'stage' | 'unstage' | 'discard',
  path: string,
  revision: string,
  member?: string,
  guard?: ClientGuard
) {
  const space = await context(chat, member);
  return exclusive(space, action, async () => {
    requireState(space.git && space.allowed(path));
    const { before, after, index } = await source(space, 'working', []);
    requireState(index);
    const { file } = await inspectFile(space, path, before, after, index);
    requireState(
      token('working', undefined, file.revision) === revision &&
        (action === 'unstage' ? file.staged : file.unstaged)
    );
    const current = disk(space, path);
    const reviewed = after.entries.get(path);
    requireState(
      current?.oid === reviewed?.oid,
      'This file has changed or uses a Git conversion. Review it in your editor.'
    );
    const previous = index.get(path);
    if (action === 'discard') {
      const bytes = previous ? await space.git.blob(previous.oid) : null;
      requireState(sameEntry((await space.git.index()).get(path), previous));
      return restore(space, [{ path, current, bytes, mode: previous?.mode }], guard);
    }
    const next = action === 'stage' ? reviewed : before.entries.get(path);
    await idle(space);
    await guard?.verify();
    await space.git.stage(
      path,
      previous,
      next,
      () => (!guard || guard.active()) && space.current() && sameEntry(disk(space, path), current)
    );
    return { ok: true };
  });
}

async function revertPlan(space: Space, turnId: string, apply: boolean) {
  const { before, after } = await source(space, 'turn', await rowsFor(space), turnId);
  const files: RevertPreview['files'] = [];
  const operations: Restore[] = [];
  let size = 0;
  for (const path of changedFiles(before, after)) {
    const current = disk(space, path);
    const previous = before.entries.get(path),
      expected = after.entries.get(path);
    if (sameEntry(current, previous)) continue;
    const manual = !sameEntry(current, expected);
    const status = !previous ? 'A' : !expected ? 'D' : 'M';
    files.push({ path, status, manual });
    const bytes = apply ? await loadBytes(space, before, path) : null;
    size += bytes?.length ?? 0;
    requireState(size <= 128 * 1024 * 1024, 'This turn is too large to restore at once.');
    operations.push({ path, current, bytes, mode: previous?.mode });
  }
  const revision = approval([
    space.chat,
    turnId,
    space.stamp,
    before.tree,
    after.tree,
    operations.map((o) => [o.path, o.current])
  ]);
  return { preview: { files, revision }, operations };
}
export async function previewRevert(chat: string, turnId: string): Promise<RevertPreview> {
  return (await revertPlan(await context(chat), turnId, false)).preview;
}
export async function revertTurn(
  chat: string,
  turnId: string,
  revision: string,
  overwrite: boolean,
  guard?: ClientGuard
) {
  const space = await context(chat);
  return exclusive(space, 'revert', async () => {
    const { preview, operations } = await revertPlan(space, turnId, true);
    requireState(preview.revision === revision && operations.length);
    requireState(
      overwrite || !preview.files.some((f) => f.manual),
      'Review the later edits before replacing them.'
    );
    return restore(space, operations, guard);
  });
}
