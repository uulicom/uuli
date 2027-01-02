// A person's own review of a team merge that stopped. Every change goes through
// the same checkout, access checks and queue as the merge step itself.
import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { basename, join } from 'node:path';
import { memory } from '@uuli/memory';
import { isUnavailable, showInFolder } from '@uuli/platform';
import { movedWords, type MergeFile, type MergeReview } from '../../chats/merge-review.ts';
import { markedPrivate, type TitledChat } from '../chat-privacy.ts';
import { treeKey } from '../folder-defaults.ts';
import { linked, previewHead, workflowChanges, type Worktree } from '../live/worktree.ts';
import { finishWorkerSession } from '../live/session.ts';
import { visibleRun } from './autonomy.ts';
import { WorkflowError } from './errors.ts';
import {
  chooseSide,
  commitReviewed,
  conflictPatch,
  incomingCommit,
  mergeState,
  movedInputs,
  provisionWorker,
  recoverMerge,
  type Side
} from './git-handoff.ts';
import { checkWorker, drain, publish, tasksFor } from './runner.ts';
import { event, locked, type Run, type Task } from './store-types.ts';

type Target = { run: Run; task: Task; peers: Task[]; tree: Worktree };

// The newest stopped merge in this team. Any of its steps can open the review.
async function target(id: string): Promise<Target | undefined> {
  const mem = await memory();
  const { db } = mem;
  const [run] = (
    await db.query<Run>(
      'select r.* from workflow_runs r join workflow_tasks t on t.run_id=r.id where t.id=$1',
      [id]
    )
  ).rows;
  if (!run || !(await visibleRun(db, run))) return;
  const peers = await tasksFor(db, run.id);
  const merges = peers.filter(
    (t) => t.child_chat_id && run.stages.find((s) => s.id === t.stage_id)?.mergeIds
  );
  const task = merges.findLast((t) => ['failed', 'interrupted', 'cancelled'].includes(t.status));
  // Later work in the same copy owns its files until it stops.
  if (
    !task?.child_chat_id ||
    !task.workspace.checkout ||
    peers.some(
      (t) =>
        t.workspace.checkout === task.workspace.checkout &&
        ['queued', 'running', 'waiting_user'].includes(t.status)
    )
  )
    return;
  const chats = await db.query<TitledChat>(
    'select id,title,created_at,title_private from chats where id=any($1::text[])',
    [[run.parent_chat_id, task.child_chat_id]]
  );
  if (chats.rows.length < 2 || (await markedPrivate(chats.rows)).size) return;
  const tree = await mem.getSetting<Worktree>(treeKey(task.child_chat_id));
  if (
    !tree?.identity ||
    tree.folder !== task.workspace.checkout ||
    !tree.branch.endsWith('/integrated') ||
    !linked(tree)
  )
    return;
  return { run, task, peers, tree };
}

function inputs({ run, task, peers }: Target) {
  const ids = run.stages.find((s) => s.id === task.stage_id)?.mergeIds ?? [];
  return ids.flatMap((id) => peers.find((t) => t.id === id) ?? []);
}

const snapshots = (found: Target) =>
  inputs(found).flatMap((t) => (t.workspace.snapshot ? [t.workspace.snapshot] : []));

async function inspect(found: Target) {
  const { tree, peers, task } = found;
  const state = await mergeState(tree);
  const incoming = 'incoming' in state ? state.incoming : undefined;
  const approval = 'approval' in state ? state.approval : undefined;
  const branches = await movedInputs(tree, snapshots(found));
  const moved = inputs(found)
    .filter((t) => t.workspace.snapshot && branches.includes(t.workspace.snapshot.branch))
    .map((t) => t.title);
  const worker = peers.find((t) => t.workspace.snapshot?.commit === incoming);
  const stat = (file: string) => {
    const info = lstatSync(join(tree.folder, file), { bigint: true, throwIfNoEntry: false });
    return info ? [info.ino, info.size, info.mtimeNs, info.mode].map(String) : null;
  };
  // Anything a person could have read in this review takes part in its token.
  const token = createHash('sha256')
    .update(
      JSON.stringify([
        await previewHead(tree),
        incoming,
        approval,
        branches,
        state.files,
        state.rows.map((row) => [row, stat(row.slice(3))]),
        inputs(found).map((t) => [t.id, t.status, t.workspace.snapshot?.commit])
      ])
    )
    .digest('hex');
  const issue = task.workspace.mergeIssue;
  const kind: MergeReview['state'] = state.interruption
    ? 'interrupted'
    : incoming
      ? 'conflict'
      : issue?.code === 'git_file_in_use'
        ? 'locked'
        : issue?.code === 'git_access_denied'
          ? 'denied'
          : 'stopped';
  return { state, token, kind, worker, issue, approval, moved };
}

export async function mergeReview(id: string): Promise<MergeReview | null> {
  const found = await target(id);
  if (!found) return null;
  const { task, tree } = found;
  const { state, token, kind, worker, issue, moved } = await inspect(found);
  const changes = await workflowChanges(tree);
  const files: MergeFile[] = state.files;
  return {
    task: task.id,
    state: kind,
    token,
    project: basename(tree.source),
    worker: worker?.title,
    files,
    edited: state.interruption?.edited ?? [],
    moved,
    held: kind === 'locked' || kind === 'denied' ? (issue?.files ?? []) : [],
    message: kind === 'stopped' ? task.receipt?.error?.userMessage : undefined,
    changedFiles: changes?.changedFiles ?? []
  };
}

export async function mergePatch(id: string, path: string, compare = false) {
  const found = await target(id);
  if (found && compare) return conflictPatch(found.tree, path);
  return found && (await workflowChanges(found.tree, path))?.patch;
}

// Give one click the registered copy, then close it again.
async function withCopy<T>(
  { run, task, tree }: Target,
  change: (session: Awaited<ReturnType<typeof provisionWorker>>) => Promise<T>
) {
  const child = task.child_chat_id!;
  const project = run.stages[0]?.envelope?.project;
  if (!project) throw new WorkflowError('permission_denied');
  const session = await provisionWorker({
    chat: child,
    runId: run.id,
    workerId: task.id,
    project,
    integrated: true
  });
  try {
    if (session.worktree.folder !== tree.folder) throw new WorkflowError('permission_denied');
    return await change(session);
  } finally {
    finishWorkerSession(child, session.id);
  }
}

// Merging an input twice changes nothing, so the whole step can simply run again.
async function requeue({ run, task }: Target) {
  const { db } = await memory();
  const queued = await db
    .transaction(async (tx) => {
      const current = await locked(tx, run.id);
      if (
        !current ||
        !['running', 'needs_user', 'paused_quota', 'interrupted'].includes(current.status) ||
        !(await visibleRun(tx, current))
      )
        return false;
      const saved = (await tasksFor(tx, run.id)).find((t) => t.id === task.id);
      const index = current.stages.findIndex((s) => s.id === task.stage_id);
      if (
        !saved ||
        index < 0 ||
        saved.stage_attempt !== task.stage_attempt ||
        !['failed', 'interrupted'].includes(saved.status)
      )
        return false;
      checkWorker({ ...current, current_stage_index: index }, saved);
      await tx.query(
        `update workflow_tasks set status='queued',finished_at=null,escalation=null,
         stage_attempt=stage_attempt+1,workspace=workspace-'mergeIssue'-'conflicts' where id=$1`,
        [saved.id]
      );
      await event(tx, run.id, 'worker_message', { afterTurn: false }, saved.id);
      await publish(tx, current);
      return true;
    })
    .catch((error) => {
      if (error instanceof WorkflowError) return false;
      throw error;
    });
  if (queued) void drain();
  return queued;
}

export type MergeAction =
  | { action: 'choose'; path: string; side: Side; hash: string | null }
  | { action: 'merge'; token: string }
  | { action: 'resume' | 'undo' | 'retry' }
  | { action: 'show'; path?: string };

export async function mergeAction(
  id: string,
  input: MergeAction
): Promise<{ ok: true; continued?: boolean } | { ok: false; stale?: boolean; message: string }> {
  const found = await target(id);
  if (!found)
    return { ok: false, stale: true, message: 'This merge has changed. Review it again.' };
  const { tree } = found;
  try {
    switch (input.action) {
      case 'choose':
        await withCopy(found, (session) => chooseSide(session, input.path, input.side, input.hash));
        return { ok: true };
      case 'show': {
        const { state, issue } = await inspect(found);
        const known = [
          ...state.files.map((f) => f.path),
          ...(state.interruption?.edited ?? []),
          ...(issue?.files ?? [])
        ];
        if (input.path !== undefined && !known.includes(input.path))
          return { ok: false, stale: true, message: 'This merge has changed. Review it again.' };
        const path = join(tree.folder, input.path ?? '');
        const there = lstatSync(path, { throwIfNoEntry: false });
        const shown = await showInFolder(there ? path : tree.folder);
        return shown && !isUnavailable(shown)
          ? { ok: true }
          : { ok: false, message: 'Uuli couldn’t open that folder.' };
      }
      case 'merge': {
        const { state, token, approval, moved } = await inspect(found);
        if (moved.length) return { ok: false, stale: true, message: movedWords(moved) };
        if (token !== input.token)
          return { ok: false, stale: true, message: 'Files changed after your review.' };
        if (!approval || state.files.some((f) => !f.choice))
          return { ok: false, message: 'Choose a version for every file first.' };
        await withCopy(found, (session) => commitReviewed(session, approval, snapshots(found)));
        return { ok: true, continued: await requeue(found) };
      }
      case 'resume':
      case 'undo':
        await withCopy(found, (session) =>
          recoverMerge(session, input.action as 'resume' | 'undo', snapshots(found))
        );
        return input.action === 'undo'
          ? { ok: true }
          : { ok: true, continued: incomingCommit(tree) ? false : await requeue(found) };
      case 'retry':
        return (await requeue(found))
          ? { ok: true, continued: true }
          : {
              ok: false,
              message: 'This team can’t continue from here. Ask for the merge again in its chat.'
            };
    }
  } catch (error) {
    if (error instanceof WorkflowError)
      return {
        ok: false,
        stale: error.code === 'worker_busy' || error.code === 'git_merge_interrupted',
        message: [error.userMessage, error.files?.slice(0, 3).join(', ')].filter(Boolean).join(' ')
      };
    throw error;
  }
}
