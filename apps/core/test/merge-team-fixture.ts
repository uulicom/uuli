// A real team merge in a throwaway project, through the same runner as the app.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { memory } from '@uuli/memory';
import type { MergeReview } from '../src/lib/chats/merge-review.ts';
const { createChat } = await import('#lib/server/chats.ts');
const { provisionWorker, snapshotWorker } = await import('#lib/server/workflows/git-handoff.ts');
const { drain, queueIdle, tasksFor } = await import('#lib/server/workflows/runner.ts');
const { envelopePermissions } = await import('#lib/server/live/worker-grants.ts');
const { stopSession } = await import('#lib/server/live/session.ts');
const { GET, POST } = await import('../src/routes/api/agents/merge/+server.ts');

export const mem = await memory();
export const access = {
  aiReadsText: true,
  liveReads: true,
  liveWrites: true,
  folders: [],
  sources: {},
  agent: { cli: 'codex' }
};
await mem.setSetting('access', access);

export type Files = Record<string, string | null>;
function write(folder: string, files: Files) {
  for (const [name, text] of Object.entries(files)) {
    const path = join(folder, name);
    mkdirSync(dirname(path), { recursive: true });
    if (text === null) rmSync(path);
    else writeFileSync(path, text);
  }
}
let serial = 0;
export async function team(base: Files, first: Files, second: Files) {
  const home = realpathSync(process.env.UULI_SCAN_HOME!);
  const source = mkdtempSync(join(home, 'Fieldnotes'));
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=t@example.invalid', ...args], {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        GIT_CONFIG_GLOBAL: join(home, 'none'),
        GIT_CONFIG_NOSYSTEM: '1'
      }
    }).trim();
  git(source, 'init', '-q', '-b', 'main');
  write(source, base);
  git(source, 'add', '.');
  git(source, 'commit', '-qm', 'Base');
  const id = 'run' + ++serial;
  const parent = (await createChat({})).id;
  const target = { cli: 'codex', profileId: 'primary', mode: 'auto' };
  const envelope = {
    version: 1,
    project: { path: source, baseBranch: 'main' },
    posture: 'auto_worktree' as const,
    allowLocalPreviews: false,
    maxConcurrency: 2,
    approvedProviders: [target]
  };
  const permissions = envelopePermissions(parent, [], envelope as never);
  const worker = { id: 'builtin-builder', target, instructions: '' };
  const stage = (name: string, rest = {}) => ({
    id: id + name,
    name,
    role: 'build',
    goal: name,
    project: source,
    permissions,
    envelope,
    dependsOn: [],
    workers: [worker],
    ...rest
  });
  const stages = [
    stage('first'),
    stage('search'),
    stage('merge', {
      mergeIds: [id + 'first', id + 'search'],
      dependsOn: [id + 'first', id + 'search']
    })
  ];
  await mem.db.query(
    "insert into workflow_runs(id,parent_chat_id,status,title,stages) values($1,$2,'running','Notes',$3)",
    [id, parent, JSON.stringify(stages)]
  );
  const copies = [];
  for (const [name, files] of [
    ['first', first],
    ['search', second]
  ] as const) {
    const chat = (await createChat({ context: 'handoff:' + parent })).id;
    const session = await provisionWorker({
      chat,
      runId: id,
      workerId: id + name,
      project: envelope.project
    });
    write(session.folder, files);
    const snapshot = await snapshotWorker(session);
    stopSession(chat);
    await mem.db.query(
      "insert into workflow_tasks(id,run_id,stage_id,agent_id,child_chat_id,status,title,goal,brief,target,workspace,finished_at) values($1,$2,$1,'builtin-builder',$3,'completed',$4,'','',$5,$6,now())",
      [
        id + name,
        id,
        chat,
        name,
        JSON.stringify(target),
        JSON.stringify({ checkout: session.folder, snapshot })
      ]
    );
    copies.push({ chat, folder: session.folder, snapshot });
  }
  const merge = id + 'merge';
  await mem.db.query(
    "insert into workflow_tasks(id,run_id,stage_id,agent_id,status,title,goal,brief,target,workspace) values($1,$2,$1,'builtin-builder','queued','merge','','',$3,'{}')",
    [merge, id, JSON.stringify(target)]
  );
  const task = async () => (await tasksFor(mem.db, id)).find((t) => t.id === merge)!;
  const settled = async () => {
    void drain();
    for (let i = 0; i < 600; i++) {
      const now = await task();
      if (!['queued', 'running'].includes(now.status) && queueIdle()) return now;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw Error('The merge step did not settle');
  };
  const read = async (path?: string, compare = false) => {
    const url = new URL('http://localhost/api/agents/merge?task=' + merge);
    if (path) url.searchParams.set('path', path);
    if (compare) url.searchParams.set('compare', '1');
    return (await GET({ url } as Parameters<typeof GET>[0])).json();
  };
  const review = async () => (await read()).review as MergeReview;
  const act = async (body: object) => {
    const request = new Request('http://localhost/api/agents/merge', {
      method: 'POST',
      body: JSON.stringify({ task: merge, ...body })
    });
    return (await POST({ request } as Parameters<typeof POST>[0])).json();
  };
  return { id, parent, source, git, copies, merge, task, settled, read, review, act };
}
