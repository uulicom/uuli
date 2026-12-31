// Desktop-only view of a posted parent summary. Do not put paths, diffs, media
// or new authority in chat_messages, model context, or the phone transcript.
import { lstatSync } from 'node:fs';
import { recipeFor, type DeliveredPreview } from '../live/preview-delivery.ts';
import { basename, join, relative } from 'node:path';
import type { AccessChoice, HandoffReceipt } from '@uuli/contract';
import { memory } from '@uuli/memory';
import { activeBlocker } from '../../chats/review-findings.ts';
import { markedPrivate, type TitledChat } from '../chat-privacy.ts';
import { treeKey } from '../folder-defaults.ts';
import {
  allSets,
  browserTarget,
  diffOf,
  mediaView,
  openTarget,
  type ChangeSet,
  type Item
} from '../live/changes.ts';
import { hashNow, hashOf, KEEP_DAYS } from '../live/journal.ts';
import { check, inside, titlesOnlyAt } from '../live/scope.ts';
import { sessionOf } from '../live/session.ts';
import {
  linked,
  previewHead,
  cleanPreview,
  workflowChanges,
  type Worktree
} from '../live/worktree.ts';
import { addable, ANY_MAX_BYTES } from '../live/write-scope.ts';
import type { GitSnapshot } from './git-handoff.ts';
import { batchRuns, summaryLine } from './posted.ts';
import { visibleSummary } from './summary.ts';

// Preview troubleshooting can re-open the same approved result after a retry.
// Exclude only that verified running task from the busy check.
export async function shareableCheckout(
  parent: string,
  task: string,
  project: string,
  resuming?: string
) {
  const mem = await memory();
  const { rows } = await mem.db.query<TitledChat & { checkout: string }>(
    `
    select c.id,c.title,c.created_at,c.title_private,t.workspace->>'checkout' as checkout
    from workflow_tasks t join workflow_runs r on r.id=t.run_id
    join chats c on c.id=t.child_chat_id join chats p on p.id=r.parent_chat_id
    where t.id=$1 and p.id=$2 and c.context='handoff:'||p.id
      and c.folder_id is not distinct from p.folder_id and p.folder_id is not distinct from r.folder_id
      and c.archived_at is null and p.archived_at is null
      and t.status='completed' and not (t.workspace ? 'supersededBy') and r.status in ('completed','waiting_gate')
      and not exists (select 1 from workflow_tasks w where w.status='running'
        and w.id is distinct from $3::text and w.workspace->>'checkout'=t.workspace->>'checkout')`,
    [task, parent, resuming ?? null]
  );
  const row = rows[0];
  if (!row?.checkout || (await markedPrivate(rows)).size) return;
  const tree =
    sessionOf(row.id)?.worktree ??
    (await mem.getSetting<import('../live/worktree.ts').Worktree>(treeKey(row.id)));
  if (tree && tree.folder === row.checkout && tree.source === project && linked(tree)) return tree;
}

type Row = {
  seed: string;
  attempt: number;
  preview: DeliveredPreview | null;
  run: string;
  task: string;
  child: string;
  checkout: string | null;
  completed: boolean;
  integration: boolean;
  previewSetup: boolean;
  snapshot: GitSnapshot | null;
  project: string | null;
  receipt: HandoffReceipt | null;
};

// Resolve against the host's summary event, not a list of child chats supplied
// by the client. A later retry or a new round cannot fill an old result card.
async function scope(parent: string, line: string) {
  if (!parent || !line) return;
  const mem = await memory();
  const { rows } = await mem.db.query<Row>(
    `select seed.id as seed,r.id as run,t.id as task,t.child_chat_id as child,
      t.stage_attempt as attempt, t.workspace->'preview' as preview,
      t.workspace->>'checkout' as checkout,t.workspace->'snapshot' as snapshot,t.receipt,
      r.status='completed' and t.status='completed' and not (t.workspace ? 'supersededBy') as completed,
      (t.workspace->>'integrated'='true' or stage->>'integrate'='true') as integration,
      coalesce(stage->'handoff'->>'preview'='true',false)
        and stage->'handoff'->'shared'->>'task' is not null as "previewSetup",
      stage->>'project' as project
      ${batchRuns}
      join workflow_events e on e.run_id=seed.id and e.kind='parent_summary' and e.payload->>'state'='posted'
      join chat_messages m on m.id=${summaryLine} and m.chat_id=r.parent_chat_id and m.role='uuli'
      join workflow_tasks t on t.run_id=r.id and t.child_chat_id is not null
      left join lateral jsonb_array_elements(r.stages) stage on stage->>'id'=t.stage_id
      where m.id=$1 and r.parent_chat_id=$2 and r.updated_at<=m.created_at
      and exists(select 1 from jsonb_array_elements(m.trail->'runs') a where a->>'id'=r.id)
      and t.stage_attempt=(select max(stage_attempt) from workflow_tasks where run_id=r.id and stage_id=t.stage_id)
      order by (case when t.workspace ? 'snapshot' then t.finished_at end) desc nulls last,t.created_at desc,
        array_position(array(select stage->>'id' from jsonb_array_elements(r.stages) stage),t.stage_id) desc,t.id`,
    [line, parent]
  );
  if (!rows.length || !(await visibleSummary(mem.db, { parent, run: rows[0].seed }))) return;
  const access = await mem.getSetting<AccessChoice>('access');
  if (!access?.agent || access.privateMode || !access.liveReads || !access.aiReadsText) return;
  return { rows, access };
}

function readable(path: string, access: AccessChoice) {
  const checked = check(path, access);
  return checked.ok && checked.path === path && !titlesOnlyAt(path, access);
}

async function checkoutOf(row: Row, access: AccessChoice) {
  // Preview setup borrows a delivered copy. Its checks and activity stay
  // visible, but only the original result owns the files and launch controls.
  if (row.previewSetup || !row.checkout) return;
  const project = row.project && check(row.project, access);
  const tree =
    sessionOf(row.child)?.worktree ??
    (await (await memory()).getSetting<Worktree>(treeKey(row.child)));
  if (
    tree?.folder === row.checkout &&
    (!project || (project.ok && project.path === tree.source)) &&
    (!row.receipt?.branch || row.receipt.branch === tree.branch) &&
    (!row.snapshot ||
      (row.snapshot.branch === tree.branch &&
        row.snapshot.worktreePath === tree.folder &&
        !!tree.identity)) &&
    linked(tree) &&
    addable(tree.source, access).ok &&
    !titlesOnlyAt(tree.source, access) &&
    readable(tree.folder, access)
  )
    return tree;
}

type Output = {
  id: string;
  set: string;
  name: string;
  media?: NonNullable<ReturnType<typeof mediaView>>['type'];
};
function belongs(set: ChangeSet, row: Row) {
  return (
    !row.previewSetup &&
    set.workerTask === row.task &&
    set.chat === row.child &&
    Date.parse(set.at) >= Date.now() - KEEP_DAYS * 86_400_000
  );
}
function inCopy(path: string, tree: Worktree, access: AccessChoice) {
  return (
    inside(tree.folder, path) &&
    readable(path, access) &&
    !titlesOnlyAt(join(tree.source, relative(tree.folder, path)), access)
  );
}

function verified(item: Item) {
  try {
    return lstatSync(item.path).size <= ANY_MAX_BYTES && hashNow(item.path) === item.last;
  } catch {
    return false;
  }
}

function saved(item: Item, access: AccessChoice, tree?: Worktree) {
  return (
    !!item.last &&
    ['create', 'edit', 'write'].includes(item.kind) &&
    item.state === 'applied' &&
    (tree ? inCopy(item.path, tree, access) : readable(item.path, access)) &&
    !!openTarget(item)
  );
}

const appEntry =
  /(?:^|\/)(?:app|pages|src)\/(?:.*\/)?(?:[+]?(?:layout|page)|index|main|app)\.(?:jsx|tsx|vue|svelte|astro)$/i;

// Look only at scoped filenames. A standalone HTML document stays a document.
export function appFiles(files: { path: string }[]) {
  const names = files.map((f) => f.path.replaceAll('\\', '/'));
  return (
    (names.some((n) => /\.html?$/i.test(n)) &&
      names.some((n) => /\.(?:css|[cm]?[jt]sx?)$/i.test(n))) ||
    names.some((n) => appEntry.test(n))
  );
}

// A shared reviewer and the merge task can both describe one branch. The latest
// snapshot defines its files even if the reviewer did not report any changes.
function changedFiles(row: Row, tree: Worktree, access: AccessChoice) {
  const changes = row.receipt?.changedFiles ?? [];
  const files = row.snapshot
    ? row.snapshot.diffStats.files.map((path) => changes.find((f) => f.path === path) ?? { path })
    : changes;
  return files.filter((f) => inCopy(join(tree.folder, f.path), tree, access));
}

function appCopy(row: Row, rows: Row[], changes: { path: string }[]) {
  if (!row.completed || !row.checkout || (!delivery(row) && !appFiles(changes))) return false;
  const integrations = rows.filter((r) => r.run === row.run && r.integration);
  // A separate builder can have a runnable-looking subset. Never present it as
  // the result once the team has an integration branch.
  return (
    !integrations.length ||
    integrations.some(
      (r) =>
        r.checkout === row.checkout && (!row.snapshot || r.snapshot?.branch === row.snapshot.branch)
    )
  );
}

function delivery(row: Row) {
  const preview = row.preview;
  if (
    !row.completed ||
    !row.snapshot ||
    !preview ||
    preview.attempt !== row.attempt ||
    preview.commit !== row.snapshot.commit ||
    preview.branch !== row.snapshot.branch ||
    typeof preview.token !== 'string' ||
    !preview.token ||
    typeof preview.command !== 'string'
  )
    return;
  return recipeFor(preview.command, preview.path);
}

async function matchesSnapshot(row: Row, tree: Worktree) {
  return (
    !row.snapshot ||
    ((await previewHead(tree)) === row.snapshot.commit && (await cleanPreview(tree)))
  );
}

// A live link must be the specific process verified for this revision.
// Similar files, chat timing and a reused port cannot identify the app.
async function borrowedPreview(row: Row, tree: Worktree, access: AccessChoice, verify: boolean) {
  if (!access.liveWrites || !delivery(row)) return;
  const { previewRows, resultUrl } = await import('../live/dev-server.ts');
  const live = previewRows().find((r) => r.token === row.preview?.token);
  if (
    !live ||
    sessionOf(live.chat)?.worktree?.folder !== tree.folder ||
    !(await matchesSnapshot(row, tree))
  )
    return;
  const preview = await resultUrl(live, verify);
  if (preview) return { preview };
}

export async function workflowResults(parent: string, line: string, verify = false) {
  const current = await scope(parent, line);
  if (!current) return [];
  const { rows, access } = current;
  const tasks = new Set(rows.map((row) => row.task));
  const sets = allSets().filter((set) => set.workerTask && tasks.has(set.workerTask));
  const seen = new Set<string>();
  const copies = new Map<string, string>();
  const results = [];
  for (const row of rows) {
    const { task, child, run, receipt } = row;
    const tree = await checkoutOf(row, access);
    const files: Output[] = [];
    const changes = tree ? changedFiles(row, tree, access) : [];
    const website = appFiles(changes);
    // Use the host's own saved items. A filename or URL mentioned in an
    // agent's answer, an older attempt or a sibling chat isn't an output.
    for (const set of sets) {
      if (!belongs(set, row) || (row.checkout && !tree)) continue;
      for (const item of set.items) {
        // Ordinary checkout edits belong in the diff. Keep authored outputs
        // and standalone web documents available in the parent.
        if (
          tree &&
          !item.doc?.generated &&
          !item.doc?.authored &&
          !(/\.html?$/i.test(item.path) && !website)
        )
          continue;
        if (seen.has(item.path) || !saved(item, access, tree) || !verified(item)) continue;
        seen.add(item.path);
        files.push({
          id: item.id,
          set: set.id,
          name: tree ? relative(tree.folder, item.path) : basename(item.path),
          media: mediaView(item)?.type
        });
      }
    }
    // Successive stages can share the same copy. The last receipt describes
    // the cumulative changes, so show that copy once.
    let copy;
    if (tree && !copies.has(tree.folder)) {
      copies.set(tree.folder, task);
      const app = appCopy(row, rows, changes);
      const { currentPreview } = await import('../live/result-preview.ts');
      const direct = await currentPreview(parent, line, task, tree.folder, verify);
      const borrowed = direct
        ? undefined
        : app
          ? await borrowedPreview(row, tree, access, verify)
          : undefined;
      copy = {
        control: direct?.id,
        staticPreview: direct?.staticPreview,
        preview: direct?.url ?? borrowed?.preview,
        starting: direct ? !direct.url : false,
        needsSetup: app && !delivery(row),
        staticFiles:
          app &&
          !delivery(row) &&
          changes.some((c) => /\.html?$/i.test(c.path)) &&
          !changes.some((c) =>
            /(?:\.(?:tsx?|jsx|vue|svelte|astro)|(?:^|\/)package\.json)$/i.test(c.path)
          ),
        app,
        changes
      };
    }
    results.push({
      run,
      task,
      child,
      files,
      copy,
      copyTask: tree ? copies.get(tree.folder) : undefined,
      checks: (receipt?.checks ?? []).map(({ name, passed, source }) => ({ name, passed, source })),
      blockers: receipt?.findings?.filter(activeBlocker).length ?? 0
    });
  }
  return results;
}

export type WorkflowResult = Awaited<ReturnType<typeof workflowResults>>[number];

export async function previewTarget(parent: string, line: string, task: string) {
  const current = await scope(parent, line);
  const row = current?.rows.find((r) => r.task === task);
  if (!current || !row || !current.access.liveWrites) return;
  const tree = await checkoutOf(row, current.access);
  if (!tree) return;
  const changes = changedFiles(row, tree, current.access);
  if (
    row.snapshot &&
    (current.rows.find((r) => !r.previewSetup && r.checkout === tree.folder)?.task !== row.task ||
      !(await matchesSnapshot(row, tree)))
  )
    return;
  if (!appCopy(row, current.rows, changes)) return;
  return {
    tree,
    commit: row.snapshot?.commit,
    recipe: delivery(row),
    existing: () => borrowedPreview(row, tree, current.access, true),
    paths: changes.map((f) => f.path),
    access: current.access
  };
}

// Explicit troubleshooting only. Review the proposal before contacting a provider.
const preparing = new Set<string>();
export async function proposePreview(parent: string, line: string, task: string) {
  if (preparing.has(task)) return 'waiting';
  preparing.add(task);
  try {
    const result = (await workflowResults(parent, line)).find((r) => r.task === task);
    if (!result?.copy?.app) return 'unavailable';
    if (result.copy.preview) return 'ready';
    if (result.copy.starting) return 'waiting';
    const { db } = await memory();
    const { rows } = await db.query<{ source: string; pending: boolean }>(
      `
      select m.id as source, exists(select 1 from workflow_proposals p
        where p.status='waiting' and p.proposal->>'parent'=$1
        and p.proposal->'shared'->>'task'=$3 and p.proposal->'batch'->'tasks'->0->>'preview'='true') as pending
      from chat_messages m join chat_messages summary on summary.id=$2 and summary.chat_id=m.chat_id
      where m.chat_id=$1 and m.role='you' and m.created_at<=summary.created_at
      order by m.created_at desc limit 1`,
      [parent, line, task]
    );
    if (!rows.length) return 'unavailable';
    if (rows[0].pending) return 'waiting';
    const { proposeAppPreview } = await import('../live/start-chats.ts');
    return await proposeAppPreview(parent, rows[0].source, task);
  } finally {
    preparing.delete(task);
  }
}

// Recheck scope on each click and page of media. Only the exact version
// produced by this worker may be opened from its parent's result.
export async function resultItem(parent: string, line: string, set: ChangeSet, id: string) {
  const current = await scope(parent, line);
  const row = current?.rows.find((r) => belongs(set, r));
  const item = set.items.find((i) => i.id === id);
  if (!current || !row || !item) return;
  const tree = await checkoutOf(row, current.access);
  if ((row.checkout && !tree) || !saved(item, current.access, tree)) return;
  return verified(item) ? item : undefined;
}

export const resultVersion = (item: Item) => hashOf(JSON.stringify([item.id, item.last]));

export function outputView(set: ChangeSet, item: Item) {
  // A document may carry a separate authoring source or notes. Only the
  // reviewed artifact crosses this boundary, never its production context.
  const { id, kind, state, added, removed, binary } = item;
  const media = mediaView(item);
  const target = openTarget(item);
  return {
    id,
    kind,
    state,
    added,
    removed,
    binary,
    media,
    opens: target ? (target.open ? 'open' : 'show') : null,
    browser: !!browserTarget(item),
    shown: basename(item.path),
    version: resultVersion(item),
    diff: media ? [] : diffOf(set, item)
  };
}

export async function resultCopy(parent: string, line: string, task: string, path?: string) {
  const current = await scope(parent, line);
  const row = current?.rows.find((r) => r.task === task);
  if (!current || !row) return;
  const tree = await checkoutOf(row, current.access);
  if (!tree) return;
  if (path === undefined) return { folder: tree.folder };
  if (
    !changedFiles(row, tree, current.access).some((f) => f.path === path) ||
    !inCopy(join(tree.folder, path), tree, current.access)
  )
    return;
  const changes = await workflowChanges(tree, path);
  // Git lists untracked files but has no patch for them. A journaled
  // creation has its own versioned preview, even without a commit.
  if (!changes?.patch) {
    const target = join(tree.folder, path);
    const peers = current.rows.filter((r) => r.checkout === tree.folder);
    for (const set of allSets()) {
      if (!peers.some((r) => belongs(set, r))) continue;
      const item = set.items.find((i) => i.path === target && i.kind === 'create' && !i.binary);
      if (!item || !(await resultItem(parent, line, set, item.id))) continue;
      const lines = diffOf(set, item);
      if (lines.length) return { patch: lines.map((l) => l.op + l.text).join('\n'), saved: true };
    }
    return;
  }
  const refreshed = await scope(parent, line);
  const latest = refreshed?.rows.find((r) => r.task === task);
  if (
    !refreshed ||
    !latest ||
    (await checkoutOf(latest, refreshed.access))?.folder !== tree.folder ||
    !inCopy(join(tree.folder, path), tree, refreshed.access)
  )
    return;
  return { patch: changes.patch };
}
