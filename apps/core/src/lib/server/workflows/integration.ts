import { diffArrays } from 'diff';
import type { Review, RecoveryGrant } from './recovery.ts';
import { join } from 'node:path';
import { readFileSync, statSync } from 'node:fs';
import type { AccessChoice } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { record } from '../diagnostics.ts';
import { treeKey } from '../folder-defaults.ts';
import { integrationPaths, linked, type Worktree } from '../live/worktree.ts';
import { sessionOf, type Session } from '../live/session.ts';
import { approvedStarter } from '../live/worker-grants.ts';
import { checkWrite, writeRoots, secondLook, NEW_TEXT_MAX } from '../live/write-scope.ts';
import { applied, newSet, projectPath } from '../live/changes.ts';
import { hashOf, applyFile } from '../live/journal.ts';
import { shown } from '../live/scope.ts';
import { validSvg } from '../live/svg.ts';
import type { Worker } from './active.ts';
import type { Task, Run } from './engine.ts';

type Input = { id: string; text: string };
const marker = /^(?:<<<<<<<|=======|>>>>>>>) UULI-INPUT/m;
const lines = (s: string) => s.split(/(?<=\n)/);
type Edit = { start: number; end: number; value: string };
function edits(base: string[], text: string) {
  const parts = diffArrays(base, lines(text), { maxEditLength: 4000, timeout: 500 });
  if (!parts) throw Error();
  const results: Edit[] = [];
  let cursor = 0;
  for (const part of parts) {
    if (part.added || part.removed) {
      let edit = results.at(-1);
      if (!edit || edit.end !== cursor) {
        edit = { start: cursor, end: cursor, value: '' };
        results.push(edit);
      }
      if (part.removed) edit.end = cursor += part.value.length;
      else edit.value += part.value.join('');
    } else cursor += part.value.length;
  }
  return results;
}

// Compare every input with the same base. Never pick a winner on an overlap.
export function combine(base: string | null, sources: Input[]) {
  const inputs = sources.filter((s, i) => sources.findIndex((t) => t.text === s.text) === i);
  if (inputs.length === 1) return inputs[0].text;
  const original = lines(base ?? '');
  const changes = inputs
    .flatMap((i) => edits(original, i.text))
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const output: string[] = [];
  let cursor = 0;
  let previous: Edit | undefined;
  for (const edit of changes) {
    if (
      previous &&
      previous.start === edit.start &&
      previous.end === edit.end &&
      previous.value === edit.value
    )
      continue;
    if (base === null || edit.start < cursor || previous?.start === edit.start)
      return (
        inputs
          .map((s, i) => (i ? '=======' : '<<<<<<<') + ' UULI-INPUT ' + s.id + '\n' + s.text + '\n')
          .join('') + '>>>>>>> UULI-INPUT\n'
      );
    output.push(...original.slice(cursor, edit.start), edit.value);
    cursor = edit.end;
    previous = edit;
  }
  return output.join('') + original.slice(cursor).join('');
}

function file(tree: Worktree, name: string, access: AccessChoice) {
  if (
    !access.liveReads ||
    !access.liveWrites ||
    access.privateMode ||
    access.aiReadsText === false ||
    !linked(tree) ||
    !projectPath(tree.folder, name) ||
    name.includes('\\')
  )
    throw Error();
  const path = join(tree.folder, name);
  const c = checkWrite(path, access, writeRoots(access, tree.folder));
  if (!c.ok || c.path !== path || !c.root.session || c.root.path !== tree.folder) throw Error();
  if (!c.exists) return { path, home: c.home, text: null };
  const stats = statSync(path);
  if (!stats.isFile() || stats.nlink !== 1 || stats.mode & 0o111 || stats.size > NEW_TEXT_MAX)
    throw Error();
  const text = readFileSync(path, 'utf8');
  if (/[\0\ufffd]/.test(text)) throw Error();
  return { path, home: c.home, text };
}

export async function capture(tree: Worktree, access: AccessChoice) {
  const files = new Map<string, string>();
  let size = 0;
  for (const name of await integrationPaths(tree)) {
    const { text } = file(tree, name, access);
    if (text === null || (size += text.length) > 2_000_000) throw Error();
    files.set(name, text);
  }
  return { files, seal: hashOf(JSON.stringify([tree.initial, [...files]])) };
}

export async function sealInput(tree: Worktree, access: AccessChoice) {
  return (await capture(tree, access)).seal;
}

export class IntegrationProblem extends Error {}
class ChangedSeed extends IntegrationProblem {
  input: Task;
  tree: Worktree;
  expected: string;
  snapshot?: Awaited<ReturnType<typeof capture>>;
  constructor(
    input: Task,
    tree: Worktree,
    expected: string,
    snapshot?: Awaited<ReturnType<typeof capture>>
  ) {
    super('Uuli couldn’t verify the starting files. Check the paused steps in Team chat.');
    this.input = input;
    this.tree = tree;
    this.expected = expected;
    this.snapshot = snapshot;
  }
}
async function prepare(run: Run, task: Task, tree: Worktree, access: AccessChoice) {
  const stage = run.stages[run.current_stage_index];
  if (
    (!stage.integrate && !stage.seedFrom) ||
    task.target.mode === 'plan' ||
    task.workspace.mode !== 'new_worktree' ||
    !tree.initial
  )
    throw Error();
  const mem = await memory();
  const seed = stage.seedFrom;
  const branches = stage.integrate ? stage.dependsOn! : [];
  if (seed) {
    const source = run.stages.find((s) => s.id === seed);
    if (
      !source?.integrate ||
      !source.project ||
      source.project !== stage.project ||
      branches.some((id) => run.stages.find((s) => s.id === id)?.seedFrom !== seed)
    )
      throw Error();
  }
  const inputs = seed ? [seed, ...branches] : branches;
  const { rows } = await mem.db.query<Task>(
    `select t.* from workflow_tasks t join chats c on t.child_chat_id=c.id
    where t.run_id=$1 and t.stage_id=any($2::text[]) and t.status='completed' and c.archived_at is null
    and c.context=$3 and c.folder_id is not distinct from $4`,
    [run.id, inputs, 'handoff:' + run.parent_chat_id, run.folder_id]
  );
  const sources = new Map<string, { tree: Worktree; files: Map<string, string> }>();
  const byFile = new Map<string, Input[]>();
  const names = new Set<string>();
  let bytes = 0;
  for (const id of inputs) {
    const input = rows.find((r) => r.stage_id === id);
    if (id === seed && (!input?.workspace.seal || !input.workspace.integrated))
      throw new IntegrationProblem(
        'The earlier integration has no verified snapshot. Start a new workflow from the reviewed project.'
      );
    if (!input?.child_chat_id || !input.workspace.seal) throw Error();
    const src = await mem.getSetting<Worktree>(treeKey(input.child_chat_id));
    if (
      !src ||
      src.source !== tree.source ||
      src.common !== tree.common ||
      src.initial !== tree.initial ||
      src.folder === tree.folder ||
      src.folder !== input.workspace.checkout
    )
      throw Error();
    const expected = (id === seed && input.workspace.continuationSeal) || input.workspace.seal;
    const startingCopy = id === seed && !stage.integrate;
    const snapshot = await capture(src, access).catch((err) => {
      if (startingCopy) throw new ChangedSeed(input, src, expected);
      throw err;
    });
    const { files, seal } = snapshot;
    if (startingCopy && seal !== expected) throw new ChangedSeed(input, src, expected, snapshot);
    if (seal !== expected)
      throw new IntegrationProblem(
        'An input changed after its worker finished. Restore the reviewed changes in that worktree before combining.'
      );
    if (id === seed && !files.size)
      throw new IntegrationProblem(
        'The earlier integration has no eligible changes to copy. Check the completed worktree.'
      );
    sources.set(id, { tree: src, files });
    for (const [name, text] of files) {
      if (!byFile.has(name)) {
        const key = name.normalize('NFC').toLowerCase();
        if (names.has(key) || names.size >= 100) throw Error();
        names.add(key);
        byFile.set(name, []);
      }
      if (
        (!seed || sources.get(seed)?.files.get(name) !== text || id === seed) &&
        (bytes += text.length) > 4_000_000
      )
        throw Error();
      byFile.get(name)!.push({ id, text });
    }
  }
  if ((await integrationPaths(tree)).length)
    throw new IntegrationProblem(
      'The integration worktree already has changes. Review and move those edits before combining.'
    );
  const plan = [...byFile].map(([name, versions]) => {
    const before = file(tree, name, access).text;
    const baseline = seed && sources.get(seed)!.files.get(name);
    let inputs = versions;
    if (seed && baseline !== undefined) {
      // Compare only new edits with the common snapshot. A tracked file
      // reverted to Git's original text disappears from the checkout diff.
      const changes = branches.flatMap((id) => {
        const branch = sources.get(id)!;
        let text = branch.files.get(name);
        if (text === undefined) {
          if (before === null || file(branch.tree, name, access).text !== before)
            throw new IntegrationProblem(
              'A builder removed or hid a file from the earlier integration. Restore the file before combining.'
            );
          text = before;
        }
        return text === baseline ? [] : [{ id, text }];
      });
      inputs = changes.length ? changes : [{ id: seed, text: baseline }];
    }
    const text = combine(baseline ?? before, inputs);
    if (text.length > NEW_TEXT_MAX || (/\.svg$/i.test(name) && !validSvg(text))) throw Error();
    const starter =
      inputs.length === 1 &&
      rows.some(
        (input) =>
          input.stage_id === inputs[0].id &&
          input.target.mode === 'auto' &&
          input.child_chat_id &&
          // Handing the checkout to review closes the old worker session.
          // Only carry the exact starter previously approved at that join.
          (seed && input.stage_id === seed
            ? task.target.mode === 'auto' && input.workspace.starterHash === hashOf(text)
            : approvedStarter(stage.permissions, input.child_chat_id, name, before, text)) &&
          approvedStarter(stage.permissions, task.child_chat_id!, name, before, text)
      );
    return {
      name,
      before,
      text,
      starter,
      why: starter ? null : secondLook(name, before, text, false)
    };
  });
  const files = plan.filter((f) => f.why);
  // Bind the second look to this checkout and the exact reviewed inputs. No
  // contents are written into workflow events, receipts or standing grants.
  const digest = hashOf(JSON.stringify([run.id, task.id, tree.folder, tree.initial, inputs, plan]));
  return { plan, files, digest, seedFolder: seed && sources.get(seed)!.tree.folder };
}

// Reconstruct the preview for interrupted runs too, including older versions
// which stopped at a generic error before writing the first file.
export async function integrationReview(id: string, version: number) {
  return (await reviewForResume(id, version))?.review;
}

export async function reviewForResume(
  id: string,
  version: number
): Promise<{ review: Review; grant?: RecoveryGrant } | undefined> {
  const mem = await memory();
  const run = (
    await mem.db.query<Run>(
      "select * from workflow_runs where id=$1 and version=$2 and status='interrupted'",
      [id, version]
    )
  ).rows[0];
  const stage = run?.stages[run.current_stage_index];
  if (!run || !(stage?.integrate || stage?.seedFrom)) return;
  const task = (
    await mem.db.query<Task>(
      "select * from workflow_tasks where run_id=$1 and stage_id=$2 and status='interrupted' order by stage_attempt desc limit 1",
      [id, stage.id]
    )
  ).rows[0];
  if (!task?.child_chat_id || task.workspace.integrated || !task.workspace.checkout) return;
  const tree = await mem.getSetting<Worktree>(treeKey(task.child_chat_id));
  const access = await mem.getSetting<AccessChoice>('access');
  if (
    !tree ||
    tree.folder !== task.workspace.checkout ||
    !access?.liveReads ||
    !access.liveWrites ||
    access.privateMode ||
    access.aiReadsText === false
  )
    return;
  const { visibleRun } = await import('./autonomy.ts');
  if (!(await visibleRun(mem.db, run))) return;
  try {
    const { files, digest } = await prepare(run, task, tree, access);
    if (files.length) return { review: { files, digest, task: task.id } };
  } catch (err) {
    if (!(err instanceof ChangedSeed)) throw err;
    const { recoveryReview } = await import('./recovery.ts');
    return recoveryReview(mem.db, run, task, err.input, err.tree, err.expected, err.snapshot);
  }
}

export async function combineWorktrees(worker: Worker, session: Session, access: AccessChoice) {
  const { run, task } = worker;
  if (task.workspace.integrated) return;
  const tree = session.worktree!;
  const { plan, files, digest, seedFolder } = await prepare(run, task, tree, access);
  if (files.length && task.workspace.integrationApproval !== digest)
    throw new IntegrationProblem(
      'Review the proposed changes to ' +
        files
          .map((f) => f.name)
          .join(', ')
          .slice(0, 300) +
        ' in Activity before combining the worktrees. No files have been applied.'
    );
  const mem = await memory();
  const fresh = await mem.getSetting<AccessChoice>('access');
  if (!fresh) throw Error();
  const set = newSet(session.chat, 'session', tree.folder, session.id);
  await mem.db.transaction(async (tx) => {
    const current = await tx.query(
      `select t.id from workflow_runs r join workflow_tasks t on t.run_id=r.id
      where r.id=$1 and r.status='running' and t.id=$2 and t.status='running'
      and t.workspace->>'claim'=$3 and t.workspace->>'checkout'=$4 for update of r,t`,
      [run.id, task.id, task.workspace.claim, tree.folder]
    );
    if (
      !current.rows.length ||
      worker.controller?.signal.aborted ||
      sessionOf(session.chat)?.id !== session.id ||
      !linked(tree)
    )
      throw Error();
    if (seedFolder) {
      const active = await tx.query(
        `select id from workflow_tasks where workspace->>'checkout'=$1
         and status in ('queued','running','aligning') limit 1`,
        [seedFolder]
      );
      if (active.rows.length)
        throw new IntegrationProblem(
          'Wait for the earlier checkout to become idle before copying its changes.'
        );
    }
    for (const { name, text, before, starter } of plan) {
      if (
        starter &&
        !approvedStarter(
          run.stages[run.current_stage_index].permissions,
          session.chat,
          name,
          before,
          text
        )
      )
        throw Error();
      const dest = file(tree, name, fresh);
      if (dest.text !== before) throw Error();
      if (text === before) continue;
      const kind = before === null ? 'create' : 'write';
      const result = applyFile({
        set: set.id,
        chat: session.chat,
        kind,
        path: dest.path,
        text,
        expect: before === null ? null : hashOf(before)
      });
      if (!result.ok) throw Error();
      applied(set, {
        kind,
        path: dest.path,
        shown: shown(dest.path, dest.home),
        root: tree.folder,
        step: result.step
      });
    }
    const starter = plan.find((p) => p.starter);
    const starterHash = starter && hashOf(starter.text);
    const conflicts = plan.filter((p) => marker.test(p.text)).map((p) => p.name);
    await tx.query('update workflow_tasks set workspace=workspace||$2::jsonb where id=$1', [
      task.id,
      JSON.stringify({ integrated: true, conflicts, starterHash })
    ]);
    task.workspace.conflicts = conflicts;
    record('team.paths', { outcome: conflicts.length ? 'conflict' : 'integrated' });
  });
}
export function unresolvedMarkers(task: Task, tree: Worktree, access: AccessChoice) {
  return task.workspace.conflicts?.some((name) =>
    marker.test(file(tree, name, access).text ?? '<<<<<<< UULI-INPUT')
  );
}
