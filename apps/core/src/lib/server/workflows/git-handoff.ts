import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { createTwoFilesPatch } from 'diff';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import {
  available,
  checkpointGit,
  mergeText,
  windowsWorktreeAvailable,
  WorktreeIssue,
  type CheckoutReview,
  type Expected
} from '@uuli/platform';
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
import { contentHash, FileChanged, replaceFile, settleReplacements } from './conflict-file.ts';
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

function staleReview(files: string[] = []) {
  const error = new WorkflowError(
    'worker_busy',
    'Files changed after your review.',
    'Ask the person to review the merge again. Never merge it for them.'
  );
  error.files = files;
  return error;
}
function explained(error: unknown) {
  if (!(error instanceof WorktreeIssue)) return error;
  const { kind, files } = error;
  if (kind === 'stale') return staleReview(files);
  const result =
    kind === 'locked'
      ? new WorkflowError('git_file_in_use')
      : kind === 'denied'
        ? new WorkflowError('git_access_denied')
        : kind === 'interrupted'
          ? new WorkflowError('git_merge_interrupted')
          : kind === 'paths'
            ? new WorkflowError(
                'worktree_create_failed',
                'These branches use file names that this computer can’t keep apart. Nothing was merged.',
                'Rename one of the files in its worker branch, then merge again.'
              )
            : kind === 'edited'
              ? new WorkflowError(
                  'worker_busy',
                  'The integration copy has files this merge would replace. Nothing was merged.',
                  'Ask the person to review those files before merging again.'
                )
              : new WorkflowError('worker_busy');
  result.files = files;
  return result;
}

async function execute(session: Session, operation: WorkerOperation, signal?: AbortSignal) {
  const tree = verify(session, signal);
  if (['commit', 'add', 'merge', 'resume', 'undo'].includes(operation.action))
    await accessFor(tree.source, signal);
  const result = await workerGit(verify(session, signal), operation, signal).catch((error) => {
    throw explained(error);
  });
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
    if (tree.branch.endsWith('/integrated')) putBack(tree, access);
    return await change(tree, access);
  } catch (error) {
    throw failure(error, 'worktree_create_failed');
  } finally {
    busy.delete(tree.folder);
  }
}

// A choice that stopped partway left the person's file aside. Put it back first.
const putBack = (tree: Worktree, access: AccessChoice) =>
  settleReplacements(tree.folder, (file) => void safeFile(tree, file, access));

// Git can leave a binary or modify/delete conflict in the checkout with no
// visible markers. Only stage a resolution after that path actually changed.
type Conflicts = { incoming: string; files: Record<string, string | null> };
const conflictKey = (tree: Worktree) => 'worker-conflicts:' + tree.branch;
// A person can keep a file exactly as the merge left it. Record that choice
// with the contents they saw, so a later edit still needs its own check.
export type Side = 'mine' | 'worker';
type Choice = { side: Side; hash: string | null; mode?: string };
type Choices = { incoming: string; files: Record<string, Choice> };
const choiceKey = (tree: Worktree) => 'worker-choices:' + tree.branch;
export function incomingCommit(tree: Worktree) {
  const reg = checkoutRegistration(tree.folder, tree.common);
  const path = reg && join(reg, 'MERGE_HEAD');
  const info = path && lstatSync(path, { throwIfNoEntry: false });
  if (!path || !info) return;
  if (!info.isFile() || info.nlink !== 1 || info.size > 128)
    throw new WorkflowError('permission_denied');
  const commit = readFileSync(path, 'utf8').trim();
  return oid.test(commit) ? commit : undefined;
}
async function choicesFor(tree: Worktree): Promise<Choices['files']> {
  const saved = await (await memory()).getSetting<Choices>(choiceKey(tree));
  return saved && saved.incoming === incomingCommit(tree) ? saved.files : {};
}
function image(path: string) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return null;
  if (!info.isFile() || info.nlink !== 1 || realpathSync(path) !== path)
    throw new WorkflowError('permission_denied');
  const bytes = readFileSync(path);
  return {
    bytes,
    hash: contentHash(bytes),
    markers: /^(?:<{7,} |>{7,} )/m.test(bytes.toString('utf8'))
  };
}
type Image = ReturnType<typeof image>;
/** What a file would add to a commit. Null when it is gone. */
function saved(path: string) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return null;
  if (info.isFile()) return contentHash(readFileSync(path));
  // A nested repository is refused when the merge is saved.
  return contentHash(info.isSymbolicLink() ? 'link\0' + readlinkSync(path) : 'folder');
}
const diskMode = (path: string) =>
  (lstatSync(path, { throwIfNoEntry: false })?.mode ?? 0) & 0o100 ? '100755' : '100644';

type Sides = ({ mode: string; oid: string } | undefined)[];
const unresolvedRow = /^(?:DD|AU|UD|UA|DU|AA|UU) /;
/** Each conflict's base, this branch's side and the incoming side. */
function conflictSides(index: string) {
  const found = new Map<string, Sides>();
  for (const row of entries(index)) {
    const tab = row.indexOf('\t');
    if (row[tab - 1] === '0') continue;
    const [, mode, oid, stage] = stageRow.exec(row) ?? [];
    if (!stage) throw new WorkflowError('permission_denied');
    const file = row.slice(tab + 1);
    const sides = found.get(file) ?? [];
    sides[Number(stage)] = { mode, oid };
    found.set(file, sides);
  }
  return found;
}

// Whether a file is still just what the merge left. Uuli can stop before it saves
// those hashes, so work the same contents out again from Git's own stages.
async function untouched(tree: Worktree, incoming: string, current: Image, sides: Sides) {
  const [, base, ours, theirs] = sides;
  const kept = ours ?? theirs;
  if (!kept || !current) return !kept && !current;
  const repo = await restricted(tree);
  let left = await repo.blob(kept.oid);
  if (ours && theirs && ours.oid !== theirs.oid)
    left =
      mergeText(
        base ? await repo.blob(base.oid) : Buffer.alloc(0),
        left,
        await repo.blob(theirs.oid),
        incoming
      )?.data ?? left;
  // Native Git may have written this file with other line endings.
  const text = (data: Buffer) => data.toString('latin1').replaceAll('\r\n', '\n');
  return text(left) === text(current.bytes);
}

/** One rule for the review and for the commit, so they never disagree. */
async function resolutions(tree: Worktree) {
  const incoming = incomingCommit(tree);
  const kept = await (await memory()).getSetting<Conflicts>(conflictKey(tree));
  const original = kept && kept.incoming === incoming ? kept.files : {};
  const choices = await choicesFor(tree);
  return async (file: string, current: Image, sides: Sides = []) => {
    const hash = current?.hash ?? null;
    const picked = Object.hasOwn(choices, file) ? choices[file] : undefined;
    // NTFS can't show that a version was executable, so the choice carries it.
    const mode = picked && (picked.mode ?? sides[picked.side === 'mine' ? 2 : 3]?.mode);
    if (picked?.hash === hash) return { choice: picked.side, edited: false, mode };
    const touched = Object.hasOwn(original, file)
      ? hash !== original[file]
      : !incoming || !(await untouched(tree, incoming, current, sides));
    const manual = touched && !current?.markers;
    return { choice: manual ? ('manual' as const) : null, edited: touched, mode };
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
  signal?: AbortSignal,
  approved?: Required<Expected>
) {
  const reg = checkoutRegistration(tree.folder, tree.common);
  if (!reg) throw new WorkflowError('permission_denied');
  const merging = lstatSync(join(reg, 'MERGE_HEAD'), { throwIfNoEntry: false });
  if (merging && (!merging.isFile() || !tree.branch.endsWith('/integrated')))
    throw new WorkflowError('permission_denied');
  const index = merging ? await execute(session, { action: 'stages' }, signal) : '';
  const sides = conflictSides(index);
  const resolution = merging ? await resolutions(tree) : undefined;
  const modes: Record<string, string> = { ...approved?.modes };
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
    const unresolved = unresolvedRow.test(row);
    if (unresolved) {
      const current = image(safeFile(tree, file, access));
      const found = await resolution?.(file, current, sides.get(file));
      if (!found?.choice) throw new WorkflowError('git_merge_conflict');
      if (found.mode && !approved) modes[file] = found.mode;
    } else if (!merging && row[0] === 'A') {
      // Staging a new file must not bypass the checks on untracked files.
      if (workerCache.test(file)) throw new WorkflowError('permission_denied');
      safeFile(tree, file, access);
    } else {
      await trackedFile(session, tree, file, access, signal);
    }
    // A staged deletion no longer matches a Git add pathspec.
    if (!merging && row.startsWith('D ') && !windowsWorktreeAvailable()) deleted.add(file);
    else if (!merging || unresolved || row[1] !== ' ') paths.add(file);
  }
  if (!paths.size && !deleted.size && !merging) return;
  const files = [...paths];
  if (!windowsWorktreeAvailable()) {
    if (approved) await checkApproved(session, tree, approved, index);
    if (paths.size) await execute(session, { action: 'add', paths: files }, signal);
    if (approved) await checkApproved(session, tree, approved, index, true);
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
  await execute(
    session,
    { action: 'commit', paths: files, expected: approved ?? { modes } },
    signal
  );
  if (merging) {
    await (await memory()).setSetting(conflictKey(tree), null);
    await (await memory()).setSetting(choiceKey(tree), null);
  }
}

// Native Git reads the files itself, so check what it is about to commit. It then
// commits only the index, which a later save can't reach. The Windows adapter
// makes the same checks against the bytes it saves.
async function checkApproved(
  session: Session,
  tree: Worktree,
  { review, modes, refs }: Required<Expected>,
  index: string,
  staged = false
) {
  const merge = review.merge!;
  await checkInputs(
    tree,
    Object.entries(refs).map(([branch, commit]) => ({ branch, commit }))
  );
  const stale = new Set<string>();
  for (const [file, hash] of Object.entries(merge.files)) {
    const path = join(tree.folder, file);
    if (saved(path) !== hash || (hash && modes[file] !== diskMode(path))) stale.add(file);
  }
  const rows = new Set(entries(await execute(session, { action: 'status' })));
  if (!staged) {
    for (const row of rows) if (!review.rows.includes(row)) stale.add(row.slice(3));
    for (const row of review.rows) if (!rows.has(row)) stale.add(row.slice(3));
  } else {
    for (const row of rows)
      if (row.startsWith('?? ') ? !review.rows.includes(row) : row[1] !== ' ')
        stale.add(row.slice(3));
    const other = (output: string) =>
      entries(output)
        .filter((row) => !Object.hasOwn(merge.files, row.slice(row.indexOf('\t') + 1)))
        .join('\0');
    if (other(index) !== other(await execute(session, { action: 'stages' }))) throw staleReview();
  }
  if (
    stale.size ||
    contentHash(index) !== merge.index ||
    (await previewHead(tree)) !== review.head ||
    incomingCommit(tree) !== merge.incoming
  )
    throw staleReview([...stale].sort());
}

type Tip = Pick<GitSnapshot, 'branch' | 'commit'>;
/** The selected branches that no longer end at the work the person approved. */
export async function movedInputs(tree: Worktree, inputs: Tip[]) {
  const moved: string[] = [];
  for (const { branch, commit } of inputs) {
    const tip = await resolveBase(tree.source, tree.common, 'refs/heads/' + branch).catch(
      () => undefined
    );
    if (tip !== commit) moved.push(branch);
  }
  return moved;
}
async function checkInputs(tree: Worktree, inputs: Tip[]) {
  const root = tree.branch.slice(0, -'integrated'.length);
  if (inputs.some((input) => !input.branch.startsWith(root) || input.branch === tree.branch))
    throw new WorkflowError('permission_denied');
  if ((await movedInputs(tree, inputs)).length)
    throw new WorkflowError(
      'worker_busy',
      'A selected branch changed after its snapshot.',
      'Check the latest worker results before selecting merge inputs.'
    );
}
const tips = (inputs: GitSnapshot[]) =>
  Object.fromEntries(inputs.map(({ branch, commit }) => [branch, commit]));

export type MergeApproval = { review: CheckoutReview; modes: Record<string, string> };
/** Commit exactly the merge a person reviewed. Anything newer needs another review. */
export function commitReviewed(session: Session, approval: MergeApproval, inputs: GitSnapshot[]) {
  return exclusive(session, undefined, async (tree, access) => {
    await checkInputs(tree, inputs);
    const approved = { ...approval, refs: tips(inputs) };
    await saveChanges(session, tree, access, approval.review.rows, new Set(), undefined, approved);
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
    // Starting again gives the same merge, so an interruption with no edits of
    // its own needs no question. Anything else waits for the person.
    const stopped = await execute(session, { action: 'recovery' }, signal);
    if (stopped) {
      const { edited } = JSON.parse(stopped) as Interruption;
      if (edited.length) {
        const error = new WorkflowError('git_merge_interrupted');
        error.files = edited;
        throw error;
      }
      await execute(session, { action: 'undo' }, signal);
    }
    if (await execute(session, { action: 'status' }, signal)) {
      const files = await conflicts();
      if (files.length) return blocked(files);
      throw new WorkflowError(
        'worker_busy',
        'The integration copy has edits. Finish them before merging other branches.'
      );
    }
    await checkInputs(tree, inputs);
    for (const { commit } of inputs) {
      let failed: unknown;
      let output = '';
      try {
        output = await execute(session, { action: 'merge', commit }, signal);
      } catch (error) {
        failed = error;
      }
      // Git exits with an error on a conflict and prints a summary on success.
      // The Windows adapter succeeds either way and returns only the conflicts.
      if (!failed && !(windowsWorktreeAvailable() && output)) continue;
      const files = failed instanceof WorkflowError && failed.files ? [] : await conflicts();
      if (!files.length) throw failed ?? new WorkflowError('worktree_create_failed');
      const original = Object.fromEntries(
        files.map((file) => [file, image(safeFile(tree, file, access))?.hash ?? null])
      );
      await (
        await memory()
      ).setSetting(conflictKey(tree), { incoming: commit, files: original } satisfies Conflicts);
      return blocked(files);
    }
    return {
      ...(await result(session, access, signal)),
      merged: true,
      conflict: false,
      conflictingFiles: [] as string[]
    };
  });
}

type Interruption = { operation: string; branch: string; edited: string[] };
export type ConflictFile = {
  path: string;
  kind: 'both' | 'added' | 'deleted-here' | 'deleted-there';
  /** This branch's side is the project's own work, not an earlier worker's. */
  own: boolean;
  choice: Side | 'manual' | null;
  /** Edited by hand since the merge or the last choice. */
  edited: boolean;
  hash: string | null;
};
const stageRow = /^(100644|100755) ([0-9a-f]{40}|[0-9a-f]{64}) ([123])\t/;

/** Read-only. Uses the saved checkout, so a finished session can be reviewed. */
export async function mergeState(tree: Worktree) {
  const { access } = await accessFor(tree.source);
  if (busy.has(tree.folder)) throw new WorkflowError('worker_busy');
  const read = async (operation: WorkerOperation) => {
    const output = await workerGit(tree, operation);
    if (output === null) throw new WorkflowError('worktree_create_failed');
    return output;
  };
  const stopped = await read({ action: 'recovery' });
  if (stopped) return { interruption: JSON.parse(stopped) as Interruption, files: [], rows: [] };
  putBack(tree, access);
  const incoming = incomingCommit(tree);
  const rows = entries(await read({ action: 'status' }));
  const files: ConflictFile[] = [];
  const index = incoming ? await read({ action: 'stages' }) : '';
  const conflicts = conflictSides(index);
  const resolution = await resolutions(tree);
  const conflicted = [...conflicts.keys()];
  const modes: Record<string, string> = {};
  const repo = conflicted.length ? await restricted(tree) : undefined;
  const initial = repo && tree.initial ? await repo.read(tree.initial) : undefined;
  const codes = new Map(rows.map((row) => [row.slice(3), row.slice(0, 2)]));
  for (const path of conflicted) {
    const current = image(safeFile(tree, path, access));
    const hash = current?.hash ?? null;
    const code = codes.get(path) ?? 'UU';
    const sides = conflicts.get(path)!;
    const { choice, edited, mode } = await resolution(path, current, sides);
    if (mode) modes[path] = mode;
    files.push({
      path,
      kind:
        code === 'AA'
          ? 'added'
          : ['DU', 'UA'].includes(code)
            ? 'deleted-here'
            : ['UD', 'AU'].includes(code)
              ? 'deleted-there'
              : 'both',
      own: initial?.get(path)?.oid === sides[2]?.oid,
      choice,
      edited,
      hash
    });
  }
  const head = incoming && (await previewHead(tree));
  if (!head) return { files, rows };
  // Everything the commit would take from disk. The index holds the rest.
  const pinned: Record<string, string | null> = {};
  for (const row of rows) {
    const path = row.slice(3);
    if (row.startsWith('?? ')) {
      if (workerCache.test(path)) continue;
      try {
        safeFile(tree, path, access);
      } catch {
        continue;
      }
    } else if (!unresolvedRow.test(row) && row[1] === ' ') continue;
    pinned[path] = saved(join(tree.folder, path));
    if (pinned[path] && !windowsWorktreeAvailable())
      modes[path] = diskMode(join(tree.folder, path));
  }
  const merge = { incoming, index: contentHash(index), files: pinned };
  const approval: MergeApproval = { review: { head, rows, merge }, modes };
  return { incoming, files, rows, approval };
}

async function restricted(tree: Worktree) {
  const reg = checkoutRegistration(tree.folder, tree.common);
  if (!reg) throw new WorkflowError('permission_denied');
  return checkpointGit(tree.folder, tree.common, reg);
}
async function stages(read: (operation: WorkerOperation) => Promise<string>, file: string) {
  const sides: ({ mode: string; oid: string } | undefined)[] = [];
  for (const row of entries(await read({ action: 'index', file }))) {
    const [, mode, oid, stage] = stageRow.exec(row) ?? [];
    if (!stage) throw new WorkflowError('permission_denied');
    sides[Number(stage)] = { mode, oid };
  }
  return sides;
}

/** This branch's file against the incoming one, without conflict markers. */
export async function conflictPatch(tree: Worktree, file: string) {
  const { access } = await accessFor(tree.source);
  safeFile(tree, file, access);
  const sides = await stages(async (operation) => {
    const output = await workerGit(tree, operation);
    if (output === null) throw new WorkflowError('worktree_create_failed');
    return output;
  }, file);
  if (!sides[2] && !sides[3]) return;
  const repo = await restricted(tree);
  const [ours, theirs] = await Promise.all(
    [sides[2], sides[3]].map((side) => (side ? repo.blob(side.oid) : Buffer.alloc(0)))
  );
  if ([ours, theirs].some((data) => data.includes(0) || data.length > 2 * 1024 * 1024))
    return 'Binary file or large change omitted\n';
  return createTwoFilesPatch(
    sides[2] ? 'a/' + file : '/dev/null',
    sides[3] ? 'b/' + file : '/dev/null',
    ours.toString(),
    theirs.toString(),
    undefined,
    undefined,
    { context: 20, timeout: 1000 }
  )?.slice(0, 256 * 1024);
}

/** Put one whole side of a conflict in the integration copy. Nothing is committed. */
export function chooseSide(session: Session, file: string, side: Side, seen: string | null) {
  return exclusive(session, undefined, async (tree, access) => {
    const incoming = incomingCommit(tree);
    const sides = conflictSides(await execute(session, { action: 'stages' })).get(file);
    if (!incoming || !sides) throw staleReview([file]);
    const entry = sides[side === 'mine' ? 2 : 3];
    const data = entry ? await (await restricted(tree)).blob(entry.oid) : null;
    const mem = await memory();
    const files = await choicesFor(tree);
    const save = (next: Choices['files']) =>
      mem.setSetting(choiceKey(tree), { incoming, files: next } satisfies Choices);
    // A choice counts only while the file matches it, so save it first. Stopping
    // after the file changed then still knows which version this is.
    const hash = data && contentHash(data);
    await save({ ...files, [file]: { side, hash, mode: entry?.mode } });
    try {
      safeFile(tree, file, access);
      // The person chose between the contents on their screen, not newer ones.
      replaceFile(tree.folder, file, seen, data, entry?.mode);
    } catch (error) {
      await save(files);
      throw error instanceof FileChanged ? staleReview([file]) : refused(error, file);
    }
  });
}
function refused(error: unknown, file: string) {
  const code = (error as NodeJS.ErrnoException).code ?? '';
  const held = code === 'EBUSY' || (windowsWorktreeAvailable() && code === 'EPERM');
  if (!held && !['EPERM', 'EACCES', 'EROFS'].includes(code)) return error;
  return explained(new WorktreeIssue(held ? 'locked' : 'denied', [file]));
}

export function recoverMerge(session: Session, action: 'resume' | 'undo', inputs: GitSnapshot[]) {
  return exclusive(session, undefined, async (tree) => {
    // Undo only puts this copy back, so it stays open when a branch has moved on.
    if (action === 'undo') return void (await execute(session, { action }));
    await checkInputs(tree, inputs);
    await execute(session, { action, expected: { refs: tips(inputs) } });
  });
}
