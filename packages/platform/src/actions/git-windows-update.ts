// One journaled change to a checkout, its index and its branch. The journal is
// complete before the first file moves, and every step can be repeated. After a
// crash the next call can finish the change or put the original files back.
import { createHash, randomUUID } from 'node:crypto';
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  unlink,
  writeFile
} from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import {
  absent,
  contents,
  directories,
  errorCode,
  folder,
  forward,
  fresh,
  indexRows,
  oidOK,
  place,
  requireSafe,
  safeName,
  WorktreeIssue,
  type Entry,
  type Store
} from './git-windows-files.ts';
import { holdsLocks, releaseLocks, takeLock } from './git-windows-lock.ts';
import { blob, blobId, ignored, stagingName } from './git-windows-tree.ts';

export const journalName = 'uuli-update';
const mergeFiles = ['MERGE_HEAD', 'MERGE_MODE', 'MERGE_MSG'];
export const updateLimit = 20_000;

type FileChange = { path: string; before: Entry | null; after: Entry | null };
export type Plan = {
  version: 1;
  id: string;
  operation: 'snapshot' | 'merge' | 'conflict' | 'resolve' | 'rebase';
  branch: string;
  head: string;
  /** The new branch tip. Null keeps the branch and leaves a paused merge. */
  tip: string | null;
  incoming?: string;
  files: FileChange[];
};
type Journal = { plan: Plan; before: Buffer; after: Buffer };

const hashed = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const existing = async (path: string, max?: number) =>
  (await absent(path)) ? undefined : contents(path, max);
const refPath = (repo: Store, branch: string) => join(repo.common, 'refs', 'heads', branch);

// Turn an operating system refusal into something the app can explain. Windows
// reports a file held by another app as busy and a folder rule as denied.
export function accessIssue(error: unknown, cwd: string, file?: string) {
  const code = errorCode(error);
  const kind = ['EBUSY', 'ETXTBSY'].includes(code ?? '')
    ? 'locked'
    : ['EPERM', 'EACCES', 'EROFS'].includes(code ?? '')
      ? 'denied'
      : undefined;
  if (!kind) return error;
  const path = (error as NodeJS.ErrnoException).path;
  const inside = path?.startsWith(cwd + sep) ? forward(path.slice(cwd.length + 1)) : undefined;
  const name = file ?? (inside?.startsWith('.uuli-') ? undefined : inside);
  return new WorktreeIssue(kind, name ? [name] : []);
}

const records = (repo: Store) => join(repo.reg, journalName);
const dropLocks = (repo: Store) => releaseLocks(repo.common, records(repo));
// Workers need their branches back while an interrupted merge waits for a person.
const releaseInputs = (repo: Store) =>
  releaseLocks(repo.common, records(repo), (name) => name.startsWith('input-'));

// Give prepared bytes their real name. They come from the journal and never from
// the lock file, which another Git tool could have replaced.
async function prepare(repo: Store, name: string, data: string | Buffer) {
  const next = join(records(repo), name + '.next');
  await rm(next, { force: true });
  await writeFile(next, data, { flag: 'wx', flush: true });
  return (path: string) => rename(next, path);
}

async function readJournal(repo: Store): Promise<Journal | undefined> {
  const dir = join(repo.reg, journalName);
  if (await absent(dir)) return;
  await folder(dir);
  if (await absent(join(dir, 'plan.json'))) return;
  const plan = JSON.parse((await contents(join(dir, 'plan.json'))).toString()) as Plan & {
    hashes: string[];
  };
  const before = await contents(join(dir, 'index.before'));
  const after = await contents(join(dir, 'index.after'));
  const entry = (e: Entry | null) =>
    e === null || (oidOK(e.oid) && (e.mode === '100644' || e.mode === '100755'));
  requireSafe(
    plan.version === 1 &&
      stagingName.test('.uuli-' + plan.id) &&
      oidOK(plan.head) &&
      (plan.tip === null || oidOK(plan.tip)) &&
      (plan.incoming === undefined || oidOK(plan.incoming)) &&
      plan.files.length <= updateLimit &&
      plan.files.every(
        (f) => safeName(f.path) && (f.before || f.after) && entry(f.before) && entry(f.after)
      ) &&
      plan.hashes[0] === hashed(before) &&
      plan.hashes[1] === hashed(after) &&
      (await contents(join(repo.reg, 'HEAD'), 1024)).toString().trim() ===
        'ref: refs/heads/' + plan.branch
  );
  return { plan, before, after };
}

async function branchTip(repo: Store, branch: string) {
  const loose = await existing(refPath(repo, branch), 128);
  if (loose) return loose.toString().trim();
  const packed = (await existing(join(repo.common, 'packed-refs')))?.toString() ?? '';
  return packed
    .split('\n')
    .find((line) => line.slice(41) === 'refs/heads/' + branch)
    ?.slice(0, 40);
}

async function committed(repo: Store, { plan, after }: Journal) {
  if (!(await absent(join(repo.reg, journalName, 'committed')))) return true;
  if (plan.tip) return (await branchTip(repo, plan.branch)) === plan.tip;
  return (
    (await existing(join(repo.reg, 'index')))?.equals(after) === true &&
    (await existing(join(repo.reg, 'MERGE_HEAD'), 128))?.toString().trim() === plan.incoming
  );
}

const staging = (repo: Store, plan: Plan) => join(repo.cwd, '.uuli-' + plan.id);
type State = 'before' | 'after' | 'missing' | 'edited';
async function stateOf(repo: Store, plan: Plan, file: FileChange): Promise<State> {
  const path = join(repo.cwd, file.path);
  const gone = () => (file.before ? (file.after ? 'missing' : 'after') : 'before');
  if (await absent(path)) return gone();
  const info = await lstat(path);
  const real = await realpath(path);
  if (real !== path) {
    // A case-insensitive disk finds the old spelling of a file being renamed.
    const name = real.startsWith(repo.cwd + sep)
      ? forward(real.slice(repo.cwd.length + 1))
      : undefined;
    return name && plan.files.some((f) => f.path === name) ? gone() : 'edited';
  }
  if (info.isDirectory()) {
    const inner = file.path + '/';
    return plan.files.some((f) => f.path.startsWith(inner)) ? gone() : 'edited';
  }
  if (!info.isFile()) return 'edited';
  let data: Buffer;
  if (info.nlink === 1) data = await contents(path);
  else {
    // A stop between naming a file and dropping its draft leaves both names.
    const i = plan.files.indexOf(file);
    const ours = await Promise.all(
      ['n', 'b'].map(async (kind) => {
        const twin = join(staging(repo, plan), kind + i);
        if (await absent(twin)) return false;
        const other = await lstat(twin);
        return other.ino === info.ino && other.dev === info.dev;
      })
    );
    if (info.nlink !== 2 || !ours.includes(true)) return 'edited';
    data = await readFile(path);
  }
  const oid = blobId(data);
  if (oid === file.after?.oid) return 'after';
  return oid === file.before?.oid ? 'before' : 'edited';
}

// Drop links left between giving a file its name and removing its draft.
async function tidyDrafts(repo: Store, { plan }: Journal) {
  const stage = staging(repo, plan);
  if (await absent(stage)) return;
  await folder(stage);
  for (const name of await readdir(stage)) {
    requireSafe(/^[bn]\d+$/.test(name));
    const path = join(stage, name);
    const info = await lstat(path);
    requireSafe(info.isFile());
    if (name[0] === 'n') await unlink(path);
    else if (info.nlink > 1) {
      // The original is back under its own name. Keep that one.
      const original = join(repo.cwd, plan.files[Number(name.slice(1))]?.path ?? '');
      const same = (await absent(original)) ? undefined : await lstat(original);
      requireSafe(same?.ino === info.ino && same.dev === info.dev);
      await unlink(path);
    }
  }
}

async function prune(cwd: string, file: string) {
  for (let dir = dirname(join(cwd, file)); dir !== cwd; dir = dirname(dir)) {
    try {
      await rmdir(dir);
    } catch {
      return;
    }
  }
}

async function forwardFiles(repo: Store, { plan }: Journal, valid: () => boolean) {
  const stage = staging(repo, plan);
  if (!plan.files.length) return;
  if (await absent(stage)) await mkdir(stage);
  await folder(stage);
  // Removing first lets a file become a folder, or change only its letter case.
  const order = plan.files.map((_, i) => i);
  order.sort((a, b) => Number(!!plan.files[a].after) - Number(!!plan.files[b].after));
  for (const i of order) {
    const file = plan.files[i];
    const path = join(repo.cwd, file.path);
    requireSafe(valid());
    try {
      const state = await stateOf(repo, plan, file);
      const backup = join(stage, 'b' + i);
      if (state === 'edited' || (state === 'missing' && (await absent(backup))))
        throw new WorktreeIssue('edited', [file.path]);
      if (state !== 'after') {
        if (state === 'before' && file.before) {
          await rename(path, backup);
          if (blobId(await contents(backup)) !== file.before.oid) {
            await place(backup, path);
            throw new WorktreeIssue('edited', [file.path]);
          }
        }
        if (file.after) {
          const draft = join(stage, 'n' + i);
          await fresh(draft, await blob(repo, file.after.oid));
          if (dirname(file.path) !== '.')
            await directories(repo.cwd, file.path.slice(0, file.path.lastIndexOf('/')));
          try {
            await place(draft, path);
          } catch (e) {
            if (errorCode(e) === 'EEXIST') throw new WorktreeIssue('edited', [file.path]);
            throw e;
          }
        }
      }
      if (!file.after) await prune(repo.cwd, file.path);
      else if (file.before?.mode !== file.after.mode || file.after.mode === '100755')
        await chmod(path, file.after.mode === '100755' ? 0o755 : 0o644);
    } catch (e) {
      throw accessIssue(e, repo.cwd, file.path);
    }
  }
}

/** What must stay true for a change to go ahead. */
export type Guard = {
  /**
   * Refuse when the checkout is no longer what was approved. Once the new index
   * is in place, `tip` is where the branch should point at that moment.
   */
  current: (tip?: string) => Promise<void>;
  valid: () => boolean;
  /** Other branches this change was approved with. Git can't move them meanwhile. */
  refs?: string[];
};

async function lockBranch(repo: Store, name: string, branch: string) {
  const parts = safeName(branch).split('/').slice(0, -1);
  await directories(repo.common, ['refs', 'heads', ...parts].join('/'));
  await takeLock(repo.common, records(repo), name, refPath(repo, branch) + '.lock');
}

async function forwardAll(repo: Store, journal: Journal, { current, valid, refs = [] }: Guard) {
  const { plan, before, after } = journal;
  const index = join(repo.reg, 'index');
  const held = async () => {
    if (!(await holdsLocks(repo.common, records(repo)))) throw new WorktreeIssue('busy');
  };
  if (plan.tip) await lockBranch(repo, 'branch.lock', plan.branch);
  for (const [i, name] of refs.entries()) await lockBranch(repo, `input-${i}.lock`, name);
  await takeLock(repo.common, records(repo), 'index.lock', index + '.lock');
  const now = await contents(index);
  requireSafe(now.equals(before) || now.equals(after));
  await forwardFiles(repo, journal, valid);
  const installIndex = await prepare(repo, 'index', after);
  const installTip = plan.tip && (await prepare(repo, 'branch', plan.tip + '\n'));
  await current();
  requireSafe(valid());
  await held();
  const latest = await contents(index);
  requireSafe(latest.equals(before) || latest.equals(after));
  if (plan.incoming && !plan.tip)
    for (const [name, text] of [
      ['MERGE_MSG', 'Combine worker changes\n'],
      ['MERGE_MODE', 'no-ff'],
      ['MERGE_HEAD', plan.incoming + '\n']
    ]) {
      await rm(join(repo.reg, name), { force: true });
      await fresh(join(repo.reg, name), text);
    }
  // An editor or another tool can act right up to each rename, and no lock stops
  // a save. So look again after each one, and take it back if anything moved.
  try {
    await installIndex(index);
    await held();
    await current(plan.head);
    if (installTip) {
      await installTip(refPath(repo, plan.branch));
      await held();
      await current(plan.tip!);
    }
  } catch (e) {
    await retract(repo, journal).catch(() => {});
    throw e;
  }
  await fresh(join(records(repo), 'committed'), '');
}

// Put back the branch and index this change just installed, and nothing newer.
// Another tool may hold the index lock by now. It read the original index, so
// that is the one it must find.
async function retract(repo: Store, { plan, before, after }: Journal) {
  if (plan.tip && (await branchTip(repo, plan.branch)) === plan.tip)
    await (
      await prepare(repo, 'branch', plan.head + '\n')
    )(refPath(repo, plan.branch));
  const index = join(repo.reg, 'index');
  if (!before.equals(after) && (await contents(index)).equals(after))
    await (
      await prepare(repo, 'index', before)
    )(index);
  if (plan.incoming && !plan.tip)
    for (const name of mergeFiles) await rm(join(repo.reg, name), { force: true });
}

async function forget(repo: Store, { plan }: Journal) {
  await rm(staging(repo, plan), { recursive: true, force: true, maxRetries: 3 });
  const dir = join(repo.reg, journalName);
  const done = dir + '-done-' + plan.id;
  await rename(dir, done);
  await rm(done, { recursive: true, force: true });
}
// A finished journal is renamed before it is deleted. Clear any that remain.
async function sweep(repo: Store) {
  for (const name of await readdir(await folder(repo.reg)))
    if (name.startsWith(journalName + '-done-'))
      await rm(await folder(join(repo.reg, name)), { recursive: true });
}
async function finish(repo: Store, journal: Journal) {
  await tidyDrafts(repo, journal);
  await dropLocks(repo);
  if (journal.plan.tip)
    for (const name of mergeFiles) await rm(join(repo.reg, name), { force: true });
  await forget(repo, journal);
}

async function rollback(repo: Store, journal: Journal) {
  const { plan, before, after } = journal;
  await tidyDrafts(repo, journal);
  const blocked = await changedFiles(repo, journal);
  if (blocked.length) throw new WorktreeIssue('interrupted', blocked);
  const stage = staging(repo, plan);
  const order = plan.files.map((_, i) => i);
  // Remove what this change added before restoring names it may have replaced.
  order.sort((a, b) => Number(!!plan.files[a].before) - Number(!!plan.files[b].before));
  for (const i of order) {
    const file = plan.files[i];
    const path = join(repo.cwd, file.path);
    try {
      const state = await stateOf(repo, plan, file);
      if (file.before && file.before.oid === file.after?.oid) {
        await chmod(path, file.before.mode === '100755' ? 0o755 : 0o644);
        continue;
      }
      if (state === 'before') continue;
      if (state === 'after' && file.after) {
        await unlink(path);
        if (!file.before) await prune(repo.cwd, file.path);
      }
      if (file.before) {
        if (file.path.includes('/'))
          await directories(repo.cwd, file.path.slice(0, file.path.lastIndexOf('/')));
        const backup = join(stage, 'b' + i);
        if (await absent(backup)) await fresh(path, await blob(repo, file.before.oid));
        else await place(backup, path);
      }
    } catch (e) {
      throw accessIssue(e, repo.cwd, file.path);
    }
  }
  const index = join(repo.reg, 'index');
  await dropLocks(repo);
  if (!before.equals(after) && (await contents(index)).equals(after)) {
    await takeLock(repo.common, records(repo), 'index.lock', index + '.lock');
    await (
      await prepare(repo, 'index', before)
    )(index);
    await dropLocks(repo);
  }
  if (plan.incoming && !plan.tip)
    for (const name of mergeFiles) await rm(join(repo.reg, name), { force: true });
  await forget(repo, journal);
}

// Every path whose contents match neither side of the interrupted change. These
// edits exist only in this checkout, so neither direction may continue.
async function changedFiles(repo: Store, journal: Journal) {
  const { plan, before } = journal;
  const planned = new Map(plan.files.map((file, i) => [file.path, { file, i }]));
  const tracked = new Map(
    indexRows(before, true)
      .filter((row) => !row.stage)
      .map((row) => [row.path, row.oid])
  );
  const edited = new Set<string>();
  // Only file moves can strand contents. A commit by itself leaves files alone.
  if (!plan.files.length) return [];
  for (const { file, i } of planned.values()) {
    const state = await stateOf(repo, plan, file);
    const moved = !(await absent(join(staging(repo, plan), 'b' + i)));
    if (state === 'edited' || (state === 'missing' && !moved)) edited.add(file.path);
    // A deleted file with no backup was removed by someone else.
    if (state === 'after' && !file.after && !moved) edited.add(file.path);
  }
  const seen = new Set<string>();
  const scan = async (parent: string, depth: number) => {
    requireSafe(depth <= 100);
    for (const name of await readdir(await folder(join(repo.cwd, parent.slice(0, -1))))) {
      if (!parent && (name === '.git' || name === '.uuli-' + plan.id)) continue;
      const file = safeName(parent + name);
      const info = await lstat(join(repo.cwd, file));
      if (info.isDirectory()) {
        if (!(await ignored(repo, file + '/'))) await scan(file + '/', depth + 1);
        continue;
      }
      seen.add(file);
      if (planned.has(file)) continue;
      const oid = tracked.get(file);
      if (oid ? !info.isFile() || blobId(await contents(join(repo.cwd, file))) !== oid : true)
        if (oid || !(await ignored(repo, file))) edited.add(file);
    }
  };
  await scan('', 0);
  for (const file of tracked.keys()) if (!seen.has(file) && !planned.has(file)) edited.add(file);
  return [...edited].sort();
}

export type Interruption = {
  operation: Plan['operation'];
  branch: string;
  edited: string[];
};

/** Changes no files. Undefined when nothing was interrupted or only tidying remains. */
export async function interruption(repo: Store): Promise<Interruption | undefined> {
  const journal = await readJournal(repo);
  if (!journal || (await committed(repo, journal)) || !journal.plan.files.length) return;
  await releaseInputs(repo);
  const { operation, branch } = journal.plan;
  return { operation, branch, edited: await changedFiles(repo, journal) };
}

// Finish work that no longer needs a decision. A moved file always asks first.
export async function settleUpdate(repo: Store) {
  await sweep(repo);
  const dir = join(repo.reg, journalName);
  const journal = await readJournal(repo);
  if (!journal) {
    // The journal was never completed, so nothing in the checkout had moved.
    if (!(await absent(dir))) await rm(await folder(dir), { recursive: true });
    return;
  }
  if (await committed(repo, journal)) await finish(repo, journal);
  else if (!journal.plan.files.length) await rollback(repo, journal);
  else {
    await releaseInputs(repo);
    throw new WorktreeIssue('interrupted', await changedFiles(repo, journal));
  }
}

export async function recoverUpdate(
  repo: Store,
  direction: 'resume' | 'undo',
  guard: (head: string) => Guard
) {
  const journal = await readJournal(repo);
  if (!journal) return settleUpdate(repo);
  const { plan } = journal;
  if (await committed(repo, journal)) return finish(repo, journal);
  requireSafe((await branchTip(repo, plan.branch)) === plan.head);
  await tidyDrafts(repo, journal);
  const edited = await changedFiles(repo, journal);
  if (edited.length) throw new WorktreeIssue('interrupted', edited);
  if (direction === 'undo') return rollback(repo, journal);
  await dropLocks(repo);
  const approved = guard(plan.head);
  await approved.current();
  try {
    await forwardAll(repo, journal, approved);
  } catch (e) {
    // The files stay as they are for another try, but nobody else should wait.
    await dropLocks(repo);
    throw e;
  }
  await finish(repo, journal);
}

export async function applyUpdate(
  repo: Store,
  input: Omit<Plan, 'version' | 'id'>,
  before: Buffer,
  after: Buffer,
  guard: Guard
) {
  const plan: Plan = { version: 1, id: randomUUID(), ...input };
  requireSafe(plan.files.length <= updateLimit);
  const journal = { plan, before, after };
  const dir = join(repo.reg, journalName);
  await folder(repo.reg);
  await mkdir(dir);
  try {
    for (const [name, data] of [
      ['index.before', before],
      ['index.after', after],
      ['plan.tmp', JSON.stringify({ ...plan, hashes: [hashed(before), hashed(after)] })]
    ] as const)
      await writeFile(join(dir, name), data, { flag: 'wx', flush: true });
    await guard.current();
    requireSafe(guard.valid());
  } catch (e) {
    await rm(dir, { recursive: true, force: true });
    throw e;
  }
  await rename(join(dir, 'plan.tmp'), join(dir, 'plan.json'));
  try {
    await forwardAll(repo, journal, guard);
  } catch (e) {
    if (!(await committed(repo, journal))) {
      await rollback(repo, journal);
      throw accessIssue(e, repo.cwd);
    }
    // It could not be taken back, but nothing may continue from it unseen.
    if (e instanceof WorktreeIssue) {
      await finish(repo, journal).catch(() => {});
      throw e;
    }
  }
  // The change is saved. An app holding a backup open only delays tidying.
  await finish(repo, journal).catch(() => {});
}

/** The folder is already gone. Release a branch lock its journal still holds. */
export async function abandonUpdate(repo: Store) {
  const journal = await readJournal(repo);
  if (journal) await dropLocks(repo);
}

/** Check every file before the journal exists, so a refusal changes nothing. */
export async function checkFiles(repo: Store, files: FileChange[], deny: (file: string) => void) {
  const plan = { files } as Plan;
  const edited: string[] = [];
  for (const file of files) {
    deny(file.path);
    const state = await stateOf(repo, plan, file);
    const same = file.before && file.before.oid === file.after?.oid;
    if (state !== 'before' && !(same && state === 'after')) edited.push(file.path);
  }
  if (edited.length) throw new WorktreeIssue('edited', edited);
}
export { branchTip };
