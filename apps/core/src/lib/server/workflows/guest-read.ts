import { lstatSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import type { AccessChoice, HandoffReceipt } from '@uuli/contract';
import type { Tx } from '@uuli/memory';
import { markedPrivate, type TitledChat } from '../chat-privacy.ts';
import { scrubTokens } from '../gate/stand-ins.ts';
import { listFolder, readFile } from '../live/files.ts';
import { cutLine, said, type LiveRead } from '../live/lines.ts';
import { validRef } from '../live/repo.ts';
import { check, titlesOnlyAt } from '../live/scope.ts';
import { searchFiles } from '../live/search.ts';
import { addable } from '../live/write-scope.ts';

export type GuestRead =
  | { tool: 'list_folder'; path?: string; depth?: number; offset?: number }
  | { tool: 'read_file'; path: string; from_line?: number; lines?: number }
  | {
      tool: 'search_files';
      query: string;
      in?: string;
      what?: 'names' | 'text' | 'both';
      limit?: number;
      offset?: number;
    }
  | {
      tool: 'repo_history';
      path?: string;
      what: 'status' | 'changes' | 'diff' | 'worktrees';
      file?: string;
      ref?: string;
      target?: string;
    };

const unavailable = () => ({
  ...said('Only files in this chat’s approved project are available.'),
  refused: true as const
});

// Paths from a listing may use ~. A relative path always starts in the approved project.
function projectPath(root: string, shown: string, name: string, access: AccessChoice) {
  if (!name || /[\\\p{Cc}]/u.test(name) || name.split('/').includes('..')) return;
  if (name === shown || name.startsWith(shown + '/')) name = root + name.slice(shown.length);
  if (name.startsWith('~')) return;
  const path = resolve(root, name);
  if (path !== root && !path.startsWith(root + sep)) return;
  const checked = check(path, access);
  if (checked.ok && checked.path === path) return path;
}

export async function guestRead(
  project: string | null | undefined,
  access: AccessChoice,
  q: GuestRead
): Promise<LiveRead> {
  if (!project || access.privateMode || !access.liveReads || access.aiReadsText !== true)
    return unavailable();
  const root = addable(project, access);
  if (!root.ok || (root.shown !== project && root.path !== project)) return unavailable();
  const name = q.tool === 'search_files' ? q.in : q.path;
  const path = projectPath(root.path, root.shown, name ?? '.', access);
  if (!path) return unavailable();
  switch (q.tool) {
    case 'list_folder':
      return listFolder(path, q.depth ?? 1, access, q.offset);
    case 'read_file':
      if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) return unavailable();
      return readFile(path, q.from_line ?? 1, q.lines ?? 200, access);
    case 'search_files':
      // Neither a parent repository nor Spotlight may supply paths to this search.
      return searchFiles(q.query, path, q.what ?? 'both', q.limit ?? 30, access, q.offset, true);
    case 'repo_history':
      if (path !== root.path || root.kind !== 'code' || titlesOnlyAt(path, access))
        return unavailable();
      return guestGit(path, access, q);
    default:
      return unavailable();
  }
}

async function guestGit(
  root: string,
  access: AccessChoice,
  q: Extract<GuestRead, { tool: 'repo_history' }>
): Promise<LiveRead> {
  const { commonDir, inspectProjectGit } = await import('../live/worktree.ts');
  let common;
  try {
    common = commonDir(root);
  } catch {
    return unavailable();
  }
  if (!common || !addable(dirname(common), access).ok || titlesOnlyAt(dirname(common), access))
    return unavailable();
  const inspect = (args: string[]) => inspectProjectGit(root, common, args);
  const allowed = (file: string) => {
    if (!file || isAbsolute(file) || file.split('/').some((p) => !p || p === '.' || p === '..'))
      return false;
    const path = projectPath(root, root, file, access);
    if (!path || titlesOnlyAt(path, access)) return false;
    const info = lstatSync(path, { throwIfNoEntry: false });
    return !info || info.isFile();
  };
  const result = (body: string): LiveRead => ({
    heading: 'Project Git',
    notes: [],
    lines: [
      {
        cite: `repo:project#${q.what}`,
        text: '',
        passage: {
          passage: cutLine(body, 12000),
          mine: false,
          file: true,
          head: 'Project Git ' + q.what
        }
      }
    ]
  });
  const failure = () => said('Git could not inspect this checkout.');
  if (q.what === 'worktrees') {
    const rows = await inspect(['worktree', 'list', '--porcelain', '-z']);
    if (rows === null) return failure();
    // Only report refs and revisions. Other checkouts are outside the project.
    return result(
      rows
        .split('\0')
        .filter((line) => /^(HEAD |branch |detached$)/.test(line))
        .join('\n') || 'No worktrees.'
    );
  }
  if (q.what === 'status') {
    const rows = await inspect([
      'status',
      '--branch',
      '--porcelain=v1',
      '--no-renames',
      '--untracked-files=all',
      '--ignore-submodules=all',
      '-z'
    ]);
    if (rows === null) return failure();
    const visible = rows
      .split('\0')
      .filter((line) => line.startsWith('## ') || allowed(line.slice(3)));
    return result(visible.join('\n') || 'No visible changes.');
  }
  if (q.what !== 'diff' && q.what !== 'changes') return unavailable();
  if (q.what === 'diff' && (!q.file || !allowed(q.file))) return unavailable();
  const revisions: string[] = [];
  for (const ref of [q.ref ?? 'HEAD', q.target]) {
    if (ref === undefined) continue;
    if (!validRef(ref)) return unavailable();
    const sha = (
      await inspect(['rev-parse', '--verify', '--end-of-options', ref + '^{commit}'])
    )?.trim();
    if (!sha || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(sha)) return failure();
    if (q.what === 'diff') {
      const entry = await inspect(['ls-tree', sha, '--', q.file!]);
      if (entry === null || (entry && !/^100[0-7]{3} blob /.test(entry))) return unavailable();
    }
    revisions.push(sha);
  }
  const flags = [
    'diff',
    '--no-renames',
    '--no-ext-diff',
    '--no-textconv',
    '--no-color',
    '--ignore-submodules=all'
  ];
  if (q.what === 'changes') {
    const rows = await inspect([...flags, '--numstat', '-z', ...revisions, '--']);
    if (rows === null) return failure();
    return result(
      rows
        .split('\0')
        .filter((line) => allowed(line.split('\t').slice(2).join('\t')))
        .join('\n') || 'No visible changes.'
    );
  }
  const patch = await inspect([...flags, ...revisions, '--', q.file!]);
  return patch === null ? failure() : result(patch || 'No differences.');
}

type Worker = TitledChat & {
  run: string;
  status: string;
  task: string;
  stage: string;
  agent: string | null;
  attempt: number;
  state: string;
  receipt: HandoffReceipt | null;
  hidden: boolean;
  latest: boolean;
};

const excerpt = (s: string | undefined | null, n: number) =>
  s ? cutLine(scrubTokens(s), n) : undefined;

function stageResult(row: Worker, detailed: boolean) {
  const r = row.receipt;
  const findings = r?.findings ?? [];
  const issues = (severity: 'blocking' | 'suggestion') =>
    findings
      .filter((f) => f.severity === severity)
      .sort(
        (a, b) =>
          Number(a.resolution?.status === 'fixed') - Number(b.resolution?.status === 'fixed')
      )
      .slice(0, detailed ? 8 : 2)
      .map((f) => ({
        severity,
        file: excerpt(f.file, 100),
        line: f.line,
        summary: excerpt(f.summary, detailed ? 320 : 150),
        resolution: excerpt(f.resolution?.status, 16)
      }));
  const shown = [...issues('blocking'), ...issues('suggestion')];
  return {
    task: detailed ? excerpt(row.task, 100) : undefined,
    stage: excerpt(row.stage, 64),
    agent: excerpt(row.agent, 64),
    attempt: row.attempt,
    status: excerpt(row.state, 32),
    branch: excerpt(r?.branch, 128),
    summary: excerpt(r?.summary, detailed ? 400 : 160),
    findings: shown.length ? shown : undefined,
    moreFindings: findings.length > shown.length ? findings.length - shown.length : undefined
  };
}

// Omit the entire run if a hidden worker may have contributed to another stage's result.
async function recentRuns(db: Tx, chat: string, detailed: boolean) {
  const parent = await db.query<TitledChat>(
    'select id,title,title_private,created_at from chats where id=$1 and archived_at is null',
    [chat]
  );
  if (!parent.rows.length || (await markedPrivate(parent.rows, db)).size) return [];
  const { rows } = await db.query<Worker>(
    `
    with recent as (
      select r.* from workflow_runs r join chats p on p.id=r.parent_chat_id
      where p.id=$1 and p.archived_at is null and p.folder_id is not distinct from r.folder_id
      order by r.updated_at desc,r.id limit 8
    )
    select r.id as run,r.title,r.status,t.id as task,t.stage_attempt as attempt,t.status as state,
      coalesce((select s->>'name' from jsonb_array_elements(r.stages) s where s->>'id'=t.stage_id limit 1),t.stage_id) as stage,
      coalesce(a.name,t.agent_id) as agent,t.receipt,c.id,c.title_private,c.created_at,
      t.stage_attempt=max(t.stage_attempt) over (partition by r.id,t.stage_id) as latest,
      case when c.id is null then t.receipt is not null or t.status<>'queued'
        else c.archived_at is not null or c.folder_id is distinct from r.folder_id
          or c.context is distinct from 'handoff:'||$1 end as hidden
    from recent r join workflow_tasks t on t.run_id=r.id
    left join agents a on a.id=t.agent_id
    left join chats c on c.id=t.child_chat_id
    order by r.updated_at desc,r.id,t.created_at desc,t.id`,
    [chat]
  );
  const hidden = await markedPrivate(
    rows.filter((row) => row.id),
    db
  );
  const runs: string[] = [];
  let left = detailed ? 24000 : 8000;
  for (const [run, workers] of Map.groupBy(rows, (row) => row.run)) {
    if (workers.some((row) => row.hidden || hidden.has(row.id))) continue;
    const { title, status } = workers[0];
    const latest = workers.filter((row) => row.latest);
    const stages = latest.map((row) => stageResult(row, detailed));
    const serialize = () =>
      JSON.stringify({
        run: detailed ? excerpt(run, 100) : undefined,
        title: excerpt(title, 100),
        status: excerpt(status, 32),
        stages,
        moreStages: latest.length - stages.length || undefined
      });
    let text = serialize();
    while (stages.length > 1 && text.length > Math.min(left, detailed ? 12000 : 2000)) {
      stages.pop();
      text = serialize();
    }
    if (text.length + 1 > left) break;
    left -= text.length + 1;
    runs.push(text);
  }
  return runs;
}

export async function guestReceipts(db: Tx, chat: string): Promise<string> {
  return (await recentRuns(db, chat, false)).join('\n');
}

export async function guestStatus(db: Tx, chat: string): Promise<LiveRead> {
  const runs = await recentRuns(db, chat, true);
  const { proposalNotes } = await import('./proposals.ts');
  const notes = await proposalNotes(db, chat);
  if (!runs.length && !notes.length) return said('No recent runs are available for this chat.');
  return {
    heading: 'Workflow progress',
    notes,
    lines: runs.map((passage) => ({
      cite: 'change:chats',
      text: '',
      passage: { passage, mine: false, file: true, head: 'Worker results' }
    }))
  };
}
