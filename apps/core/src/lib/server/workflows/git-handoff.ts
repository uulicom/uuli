import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { available } from '@uuli/platform';
import { treeKey } from '../folder-defaults.ts';
import { check, inside, titlesOnlyAt } from '../live/scope.ts';
import { addable } from '../live/write-scope.ts';
import { gitFileName } from '../live/worktree-paths.ts';
import { validRef } from '../live/repo.ts';
import {
  beginWork,
  checkoutRegistration,
  commonDir,
  inspectProjectGit,
  linked,
  previewHead,
  workerGit,
  type Worktree,
  type WorkerOperation
} from '../live/worktree.ts';
import { sessionOf, startSession, restrictWorkerSession, type Session } from '../live/session.ts';
import {
  bindRevision,
  checkAssignment,
  staleRevision,
  type BoundRevision,
  type Revision
} from './revisions.ts';
import { failure, WorkflowError } from './errors.ts';

export type GitSnapshot = {
  baseCommit?: string;
  dirty?: boolean;
  branch: string;
  worktreePath: string;
  commit: string;
  skipped?: string[];
  diffStats: { files: string[]; binary: string[]; added: number; removed: number };
};
type WorkerSession = Session & { worktree: Worktree };
type Start = {
  chat: string;
  runId: string;
  workerId: string;
  project: { path: string; baseBranch: string };
  from?: GitSnapshot;
  revision?: BoundRevision;
  expectedCheckout?: string;
  previous?: GitSnapshot;
  sharedChat?: string;
  integrated?: boolean;
  signal?: AbortSignal;
};
const oid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const prefix = (id: string) =>
  /^[a-f0-9-]{24,}$/.test(id)
    ? id.replaceAll('-', '').slice(0, 12)
    : createHash('sha256').update(id).digest('hex').slice(0, 12);
const busy = new Set<string>();
const stop = (signal?: AbortSignal) => {
  if (signal?.aborted) throw new WorkflowError('cancelled');
};

async function accessFor(source: string, signal?: AbortSignal) {
  const access = await (await memory()).getSetting<AccessChoice>('access');
  stop(signal);
  if (access?.privateMode) throw new WorkflowError('private_mode');
  if (
    !access?.liveReads ||
    !access.liveWrites ||
    !access.aiReadsText ||
    titlesOnlyAt(source, access)
  )
    throw new WorkflowError('permission_denied');
  const project = addable(source, access);
  if (!project.ok || project.kind !== 'code') throw new WorkflowError('permission_denied');
  const common = commonDir(project.path);
  if (!common || !addable(dirname(common), access).ok || titlesOnlyAt(dirname(common), access))
    throw new WorkflowError('permission_denied');
  return { access, source: project.path, common };
}

export async function selectRevision(
  path: string,
  selection: Revision,
  parent: string,
  signal?: AbortSignal
) {
  const { source, common } = await accessFor(path, signal);
  const result = await bindRevision(source, common, selection, undefined, undefined, parent);
  stop(signal);
  return result;
}

async function resolveBase(source: string, common: string, base: string, from?: GitSnapshot) {
  // A reviewed picker choice is ref@oid. PR tickets have already been verified
  // and pass their exact local oid, never an untrusted revision expression.
  const at = from ? -1 : base.lastIndexOf('@');
  const name = at < 0 ? base : base.slice(0, at);
  const pinned = at < 0 ? undefined : base.slice(at + 1);
  const exact = !from && at < 0 && oid.test(name);
  const ref = from
    ? 'refs/heads/' + from.branch
    : exact
      ? name
      : name === 'HEAD' || name === 'head'
        ? 'HEAD'
        : name === 'local'
          ? 'refs/heads/main'
          : name.startsWith('origin/')
            ? 'refs/remotes/' + name
            : name.startsWith('refs/')
              ? name
              : 'refs/heads/' + name;
  if (
    !validRef(ref) ||
    (ref !== 'HEAD' && !exact && !/^refs\/(heads|remotes\/origin)\//.test(ref)) ||
    (pinned !== undefined && !oid.test(pinned))
  )
    throw new WorkflowError('permission_denied');
  const tip = (
    await inspectProjectGit(source, common, [
      '--no-replace-objects',
      'rev-parse',
      '--verify',
      ref + '^{commit}'
    ])
  )?.trim();
  if ((exact && name !== tip) || (pinned !== undefined && pinned !== tip))
    throw new WorkflowError(
      'worktree_create_failed',
      'The reviewed starting point changed or is unavailable. Choose the branch again.'
    );
  if (!tip || !oid.test(tip))
    throw new WorkflowError(
      'worktree_create_failed',
      'The selected starting branch is unavailable. Check its local Git history.'
    );
  if (!from) return tip;
  if (
    !oid.test(from.commit) ||
    (tip !== from.commit &&
      (await inspectProjectGit(source, common, [
        '--no-replace-objects',
        'merge-base',
        '--is-ancestor',
        from.commit,
        tip
      ])) === null)
  )
    throw new WorkflowError(
      'permission_denied',
      'The worker branch no longer contains the requested snapshot.'
    );
  return from.commit;
}

// The sole cross-run attachment is an explicit preview troubleshooting request
// on a previously completed result, approved in the same parent chat.
async function approvedPreview(
  run: string,
  task: string,
  chat: string,
  owner: string,
  tree: Worktree
) {
  const { db } = await memory();
  const [binding] = (
    await db.query<{ parent: string; source: string }>(
      `
   select r.parent_chat_id as parent,t.id as source
   from workflow_runs r join workflow_tasks w on w.run_id=r.id
   cross join lateral jsonb_array_elements(r.stages) s
   join workflow_tasks t on t.id=s->'handoff'->'shared'->>'task'
   where r.id=$1 and w.id=$2 and w.child_chat_id=$3 and w.status='running' and s->>'id'=w.stage_id
   and s->>'previewChat'=$4 and t.child_chat_id=$4 and s->'handoff'->>'preview'='true'
   and s->'handoff'->'shared'->>'folder'=$5 and s->'handoff'->'shared'->>'branch'=$6`,
      [run, task, chat, owner, tree.folder, tree.branch]
    )
  ).rows;
  if (!binding) return false;
  const { shareableCheckout } = await import('./results.ts');
  const result = await shareableCheckout(binding.parent, binding.source, tree.source, task);
  return result?.folder === tree.folder && result.branch === tree.branch;
}

// A saved chat owns a registration, never an arbitrary path supplied by the model.
export async function provisionWorker({
  chat,
  runId,
  workerId,
  project,
  revision,
  previous,
  expectedCheckout,
  from,
  sharedChat,
  integrated,
  signal
}: Start): Promise<WorkerSession> {
  try {
    if (!available('team-git'))
      throw new WorkflowError(
        'worktree_create_failed',
        'Windows cannot isolate Git merges for a team yet.',
        'Use a worker without project access, or start this team on Mac or Linux.'
      );
    const { access, source, common } = await accessFor(project.path, signal);
    const root = 'uuli/' + prefix(runId) + '/';
    const branch = root + (integrated ? 'integrated' : prefix(workerId));
    if (
      (from && (!from.branch.startsWith(root) || sharedChat || integrated)) ||
      (sharedChat && integrated) ||
      (revision && (sharedChat || integrated || from || !revision.repository))
    )
      throw new WorkflowError('permission_denied');
    const mem = await memory();
    const saved = await mem.getSetting<Worktree>(treeKey(chat));
    const owner = sharedChat ? await mem.getSetting<Worktree>(treeKey(sharedChat)) : undefined;
    if (sharedChat && (!owner || (saved && saved.folder !== owner.folder)))
      throw new WorkflowError('worker_not_found');
    const tree = saved ?? owner;
    if (expectedCheckout && (!saved || saved.folder !== expectedCheckout || !linked(saved)))
      throw new WorkflowError(
        'worktree_create_failed',
        'The saved worker checkout is missing or no longer linked.'
      );
    if (revision) {
      if (!tree && previous) throw staleRevision();
      await bindRevision(source, common, revision.selection, revision);
    }
    if (from && tree && tree.initial !== from.commit) throw staleRevision();
    let session = sessionOf(chat);
    if (tree) {
      if (
        !tree.identity ||
        tree.source !== source ||
        tree.common !== common ||
        !linked(tree) ||
        (!tree.branch.startsWith(root) &&
          (!sharedChat || !(await approvedPreview(runId, workerId, chat, sharedChat, tree)))) ||
        (!owner && tree.branch !== branch) ||
        (owner && tree.branch !== owner.branch) ||
        (session && session.worktree?.folder !== tree.folder)
      )
        throw new WorkflowError('permission_denied');
      const { activeChats } = await import('../chats.ts');
      const active = activeChats();
      const peers = await mem.db.query<{ child_chat_id: string; status: string }>(
        `select t.child_chat_id,t.status from workflow_tasks t
       left join settings s on s.key='chat-worktree:'||t.child_chat_id
       where t.child_chat_id<>$1 and (t.workspace->>'checkout'=$2 or s.value->>'folder'=$2)`,
        [chat, tree.folder]
      );
      if (
        busy.has(tree.folder) ||
        (sharedChat && Object.hasOwn(active, sharedChat)) ||
        peers.rows.some((p) => p.status === 'running' || Object.hasOwn(active, p.child_chat_id))
      )
        throw new WorkflowError('worker_busy');
      stop(signal);
      if (!session) {
        const held = startSession(chat, tree.folder, access, Date.now(), tree, false);
        if (!held.ok) throw new WorkflowError('worktree_create_failed', held.message);
        session = held.session;
        if (!saved) await mem.setSetting(treeKey(chat), tree);
      }
    } else {
      if (session) throw new WorkflowError('worker_busy');
      const commit =
        revision?.selection.sha ?? (await resolveBase(source, common, project.baseBranch, from));
      stop(signal);
      const made = await beginWork(
        chat,
        source,
        'head',
        undefined,
        false,
        signal,
        [],
        undefined,
        undefined,
        { branch, commit }
      );
      if (!made.ok) throw new WorkflowError('worktree_create_failed', made.message);
      session = made.session;
    }
    stop(signal);
    if (!session.worktree || !restrictWorkerSession(chat, session.id))
      throw new WorkflowError('permission_denied');
    const active = sessionOf(chat) as WorkerSession;
    if (revision) {
      const current = verify(active, signal);
      if (
        current.source !== source ||
        current.common !== common ||
        current.branch !== branch ||
        (previous && (previous.worktreePath !== current.folder || previous.branch !== branch))
      )
        throw staleRevision();
      await checkAssignment(current, revision, previous?.commit ?? revision.selection.sha);
    }
    return active;
  } catch (error) {
    throw failure(error, 'worktree_create_failed');
  }
}

function validName(file: string) {
  if (!gitFileName(file) || file.split('/').some((p) => p.toLowerCase() === '.git'))
    throw new WorkflowError('permission_denied');
}
function safeFile(tree: Worktree, file: string, access: AccessChoice) {
  validName(file);
  const path = join(tree.folder, file);
  const info = lstatSync(path, { throwIfNoEntry: false });
  const result = check(path, access, info?.size);
  if (
    !result.ok ||
    result.path !== path ||
    titlesOnlyAt(path, access) ||
    titlesOnlyAt(join(tree.source, file), access) ||
    (info && (!info.isFile() || info.nlink !== 1 || realpathSync(path) !== path))
  )
    throw new WorkflowError(
      'permission_denied',
      'A protected or linked file cannot be included in the worker snapshot.'
    );
  return path;
}

async function trackedFile(
  session: Session,
  tree: Worktree,
  file: string,
  access: AccessChoice,
  signal?: AbortSignal
) {
  validName(file);
  const path = join(tree.folder, file);
  if (!lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink())
    return safeFile(tree, file, access);
  const link = readlinkSync(path);
  const target = resolve(dirname(path), link);
  const checked = check(path, access);
  if (
    isAbsolute(link) ||
    !inside(tree.folder, target) ||
    realpathSync(dirname(path)) !== dirname(path) ||
    !checked.ok ||
    checked.path !== target ||
    realpathSync(path) !== target ||
    titlesOnlyAt(path, access) ||
    titlesOnlyAt(join(tree.source, file), access) ||
    titlesOnlyAt(target, access) ||
    titlesOnlyAt(join(tree.source, relative(tree.folder, target)), access) ||
    !(await execute(session, { action: 'index', file }, signal)).startsWith('120000 ')
  )
    throw new WorkflowError('permission_denied');
  return path;
}

function verify(session: Session, signal?: AbortSignal): Worktree {
  stop(signal);
  const tree = session.worktree;
  if (
    !tree?.identity ||
    !tree.initial ||
    !tree.branch.startsWith('uuli/') ||
    session.folder !== tree.folder ||
    sessionOf(session.chat)?.id !== session.id ||
    !linked(tree)
  )
    throw new WorkflowError('permission_denied');
  return tree;
}

async function execute(session: Session, operation: WorkerOperation, signal?: AbortSignal) {
  const tree = verify(session, signal);
  if (['commit', 'add', 'merge'].includes(operation.action)) await accessFor(tree.source, signal);
  const result = await workerGit(verify(session, signal), operation, signal);
  verify(session, signal);
  if (result === null)
    throw new WorkflowError(
      'worktree_create_failed',
      'Git couldn’t finish the local handoff. The working copy is available for review.'
    );
  return result;
}

const entries = (output: string) => output.split('\0').filter(Boolean);
async function result(
  session: Session,
  access: AccessChoice,
  signal?: AbortSignal,
  remaining?: string[]
): Promise<GitSnapshot> {
  const tree = verify(session, signal);
  const commit = await previewHead(tree);
  if (!commit) throw new WorkflowError('worktree_create_failed');
  const diffStats: GitSnapshot['diffStats'] = { files: [], binary: [], added: 0, removed: 0 };
  for (const line of entries(
    await execute(session, { action: 'changes', commit: tree.initial! }, signal)
  )) {
    const [added, removed, ...parts] = line.split('\t');
    const file = parts.join('\t');
    await trackedFile(session, tree, file, access, signal);
    diffStats.files.push(file);
    if (added === '-' && removed === '-') diffStats.binary.push(file);
    else if (/^\d+$/.test(added) && /^\d+$/.test(removed)) {
      diffStats.added += Number(added);
      diffStats.removed += Number(removed);
    } else throw new WorkflowError('worktree_create_failed');
  }
  const status = await execute(session, { action: 'status' }, signal);
  if (remaining) {
    for (const row of entries(status)) remaining.push(row);
  }
  if ((await previewHead(tree)) !== commit) throw new WorkflowError('worker_busy');
  return {
    baseCommit: tree.initial,
    dirty: !!status,
    branch: tree.branch,
    worktreePath: tree.folder,
    commit,
    diffStats
  };
}

async function exclusive<T>(
  session: Session,
  signal: AbortSignal | undefined,
  change: (tree: Worktree, access: AccessChoice) => Promise<T>
) {
  const tree = verify(session, signal);
  if (busy.has(tree.folder)) throw new WorkflowError('worker_busy');
  busy.add(tree.folder);
  try {
    const { access } = await accessFor(tree.source, signal);
    return await change(tree, access);
  } catch (error) {
    throw failure(error, 'worktree_create_failed');
  } finally {
    busy.delete(tree.folder);
  }
}

// Git can leave a binary or modify/delete conflict in the checkout with no
// visible markers. Only stage a resolution after that path actually changed.
const conflictKey = (tree: Worktree) => 'worker-conflicts:' + tree.branch;
function image(path: string) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return null;
  if (!info.isFile() || info.nlink !== 1 || realpathSync(path) !== path)
    throw new WorkflowError('permission_denied');
  const bytes = readFileSync(path);
  return {
    hash: createHash('sha256').update(bytes).digest('hex'),
    markers: /^(?:<{7,} |>{7,} )/m.test(bytes.toString('utf8'))
  };
}
const workerCache = /(^|\/)(node_modules|target\/\.uuli-cargo|\.venv\/uuli-packages)(\/|$)/;

export function snapshotWorker(session: Session, signal?: AbortSignal) {
  return exclusive(session, signal, async (tree, access) => {
    const skipped = new Set<string>();
    let pending = entries(await execute(session, { action: 'status' }, signal));
    for (let attempt = 0; attempt < 2; attempt++) {
      await saveChanges(session, tree, access, pending, skipped, signal);
      const remaining: string[] = [];
      const snapshot = await result(session, access, signal, remaining);
      // A preview can create files while Git commits. Never add late arrivals on retry.
      pending = remaining.filter((row) => !row.startsWith('?? '));
      if (!pending.length) {
        const late = remaining.filter((row) => !skipped.has(row));
        const warnings: string[] = [];
        if (skipped.size)
          warnings.push(`Skipped ${skipped.size} untracked cache, linked or protected entries.`);
        if (late.length)
          warnings.push(`Review ${late.length} new untracked entries left outside the snapshot.`);
        if (warnings.length) snapshot.skipped = warnings;
        return snapshot;
      }
    }
    throw new WorkflowError(
      'worker_busy',
      'Tracked files kept changing during the snapshot. Check this worker’s copy before merging.'
    );
  });
}

async function saveChanges(
  session: Session,
  tree: Worktree,
  access: AccessChoice,
  dirty: string[],
  skipped: Set<string>,
  signal?: AbortSignal
) {
  const reg = checkoutRegistration(tree.folder, tree.common);
  if (!reg) throw new WorkflowError('permission_denied');
  const merging = lstatSync(join(reg, 'MERGE_HEAD'), { throwIfNoEntry: false });
  if (merging && (!merging.isFile() || !tree.branch.endsWith('/integrated')))
    throw new WorkflowError('permission_denied');
  const conflicts = merging
    ? await (await memory()).getSetting<Record<string, string | null>>(conflictKey(tree))
    : undefined;
  const paths = new Set<string>();
  const deleted = new Set<string>();
  for (const row of dirty) {
    const file = row.slice(3);
    if (row.startsWith('?? ')) {
      if (workerCache.test(file)) {
        skipped.add(row);
        continue;
      }
      try {
        safeFile(tree, file, access);
        paths.add(file);
      } catch (error) {
        if (!(error instanceof WorkflowError) || error.code !== 'permission_denied') throw error;
        skipped.add(row);
      }
      continue;
    }
    const unresolved = /^(?:DD|AU|UD|UA|DU|AA|UU) /.test(row);
    if (unresolved) {
      const current = image(safeFile(tree, file, access));
      if (
        !conflicts ||
        !Object.hasOwn(conflicts, file) ||
        current?.markers ||
        conflicts[file] === (current?.hash ?? null)
      )
        throw new WorkflowError('git_merge_conflict');
    } else if (!merging && row[0] === 'A') {
      // Staging a new file must not bypass the checks on untracked files.
      if (workerCache.test(file)) throw new WorkflowError('permission_denied');
      safeFile(tree, file, access);
    } else {
      await trackedFile(session, tree, file, access, signal);
    }
    // A staged deletion no longer matches a Git add pathspec.
    if (!merging && row.startsWith('D ') && process.platform !== 'win32') deleted.add(file);
    else if (!merging || unresolved || row[1] !== ' ') paths.add(file);
  }
  if (!paths.size && !deleted.size && !merging) return;
  const files = [...paths];
  if (process.platform !== 'win32') {
    if (paths.size) await execute(session, { action: 'add', paths: files }, signal);
    if (!merging) {
      // Restaging the final contents can undo every staged change.
      const staged = entries(await execute(session, { action: 'status' }, signal)).filter(
        (row) => row[0] !== ' ' && !row.startsWith('?? ')
      );
      if (
        staged.some(
          (row) => !paths.has(row.slice(3)) && !(row.startsWith('D ') && deleted.has(row.slice(3)))
        )
      )
        throw new WorkflowError('worker_busy');
      if (!staged.length) return;
    }
  }
  await execute(session, { action: 'commit', paths: files }, signal);
  if (merging) await (await memory()).setSetting(conflictKey(tree), null);
}

export function inspectSavedWork(session: Session, previous?: GitSnapshot, signal?: AbortSignal) {
  return exclusive(session, signal, async (tree) => {
    const head = await previewHead(tree);
    if (!head) throw new WorkflowError('worktree_create_failed');
    return {
      dirty: !!(await execute(session, { action: 'status' }, signal)),
      headChanged: head !== (previous?.commit ?? tree.initial)
    };
  });
}

export function mergeBranches(session: Session, inputs: GitSnapshot[], signal?: AbortSignal) {
  return exclusive(session, signal, async (tree, access) => {
    if (!tree.branch.endsWith('/integrated') || !inputs.length)
      throw new WorkflowError('permission_denied');
    const conflicts = async () => entries(await execute(session, { action: 'conflicts' }, signal));
    const blocked = async (files: string[]) => {
      for (const file of files) safeFile(tree, file, access);
      return {
        ...(await result(session, access, signal)),
        merged: false,
        conflict: true,
        conflictingFiles: files
      };
    };
    if (await execute(session, { action: 'status' }, signal)) {
      const files = await conflicts();
      if (files.length) return blocked(files);
      throw new WorkflowError(
        'worker_busy',
        'The integration copy has edits. Finish them before merging other branches.'
      );
    }
    // A clean index can still be midway through a merge. Preserve the saved state.
    const registration = checkoutRegistration(tree.folder, tree.common);
    if (!registration || lstatSync(join(registration, 'MERGE_HEAD'), { throwIfNoEntry: false }))
      throw new WorkflowError(
        'worker_busy',
        'Check the interrupted integration before merging again.'
      );
    const root = tree.branch.slice(0, -'integrated'.length);
    for (const input of inputs) {
      if (!input.branch.startsWith(root) || input.branch === tree.branch)
        throw new WorkflowError('permission_denied');
      const head = await resolveBase(tree.source, tree.common, 'refs/heads/' + input.branch);
      if (head !== input.commit)
        throw new WorkflowError(
          'worker_busy',
          'A selected branch changed after its snapshot.',
          'Check the latest worker results before selecting merge inputs.'
        );
    }
    for (const { commit } of inputs) {
      try {
        const output = await execute(session, { action: 'merge', commit }, signal);
        if (process.platform === 'win32' && output) return blocked(entries(output));
      } catch (error) {
        const files = await conflicts();
        if (!files.length) throw error;
        const original = Object.fromEntries(
          files.map((file) => [file, image(safeFile(tree, file, access))?.hash ?? null])
        );
        await (await memory()).setSetting(conflictKey(tree), original);
        return blocked(files);
      }
    }
    return {
      ...(await result(session, access, signal)),
      merged: true,
      conflict: false,
      conflictingFiles: [] as string[]
    };
  });
}
