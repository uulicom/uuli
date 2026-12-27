import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync
} from 'node:fs';
import { join } from 'node:path';
import { memory } from '@uuli/memory';
import type { AccessChoice } from '@uuli/contract';
import type { FolderDefaults } from '../chats/models.ts';
import {
  configSources,
  validateRepoConfig,
  repoDevelopment,
  type ConfigSource,
  type RepoConfig,
  type RepoReview
} from '../chats/repo-config.ts';
import { developerIdentity, folderKey, projectKey } from './folder-defaults.ts';
import { titlesOnlyAt } from './live/scope.ts';
import { addable } from './live/write-scope.ts';
import { record } from './diagnostics.ts';
import { logApproval } from './approval-history.ts';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const maxBytes = 64 * 1024;
type Candidate = { source: ConfigSource; revision: string; config: RepoConfig };
type Saved = FolderDefaults & {
  identity: string;
  approved?: Candidate;
  deferred?: string;
};

// Validate paths before and after opening, including the intermediate .uuli directory.
// A broken higher-priority config never falls through to another format.
export function readRepoConfig(
  root: string
): Candidate | { source: ConfigSource; problem: string } | undefined {
  for (const source of configSources) {
    try {
      const path = join(root, source);
      if (source === '.uuli/config.json') {
        const dir = join(root, '.uuli');
        const parent = lstatSync(dir, { throwIfNoEntry: false });
        if (!parent) continue;
        if (!parent.isDirectory() || realpathSync(dir) !== dir) throw Error();
      }
      const info = lstatSync(path, { throwIfNoEntry: false });
      if (!info) continue;
      if (!info.isFile() || info.nlink !== 1 || info.size > maxBytes || realpathSync(path) !== path)
        throw Error();
      const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const st = fstatSync(fd);
        if (
          !st.isFile() ||
          st.nlink !== 1 ||
          st.dev !== info.dev ||
          st.ino !== info.ino ||
          st.size !== info.size ||
          realpathSync(path) !== path
        )
          throw Error();
        const buf = Buffer.alloc(st.size + 1);
        if (readSync(fd, buf, 0, buf.length, 0) !== st.size) throw Error();
        const input = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, st.size))
        );
        const result = validateRepoConfig(source, input);
        if ('problem' in result) return { source, problem: result.problem };
        return { source, config: result.config, revision: hash(JSON.stringify([source, input])) };
      } finally {
        closeSync(fd);
      }
    } catch {
      return {
        source,
        problem:
          'Use a valid JSON file up to 64 KB inside this repository. Links are not supported.'
      };
    }
  }
}

const projectId = (path: string) => 'repository-' + hash(path);
const savedKey = (path: string) => folderKey(projectId(path));
async function savedFor(path: string, root: string) {
  const id = projectId(path);
  if (lstatSync(join(root, '.git'), { throwIfNoEntry: false })?.isSymbolicLink()) return;
  const identity = developerIdentity(id, root);
  if (!identity) return;
  const saved = await (await memory()).getSetting<Saved>(savedKey(path));
  return saved?.identity === identity ? saved : { identity };
}
export async function approvedRepoConfig(path: string) {
  const access = await (await memory()).getSetting<AccessChoice>('access');
  if (!access?.liveReads || access.privateMode) return;
  const root = addable(path, access);
  if (!root.ok || root.kind !== 'code' || titlesOnlyAt(root.path, access)) return;
  return (await savedFor(root.shown, root.path))?.approved?.config;
}

// A separate project-scoped folder record keeps repository settings out of permission
// inheritance. A chat can use this fallback without belonging to any sidebar folder.
export async function repositoryDefaults(path: string, root: string) {
  const saved = await savedFor(path, root);
  if (!saved?.approved || !saved.development || saved.project !== path || !saved.isolated) return;
  const { registeredProject } = await import('./projects.ts');
  if (!(await registeredProject(path))) return;
  return {
    id: projectId(path),
    defaults: { project: path, isolated: true, development: saved.development }
  };
}

export type ReviewAction = 'inspect' | 'apply' | 'defer' | 'forget';
export async function reviewRepository(
  path: string,
  action: ReviewAction,
  revision?: string
): Promise<RepoReview> {
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  if (!access?.liveReads || access.privateMode)
    return { state: 'none', problem: 'Check file access and Private mode in Settings.' };
  const root = addable(path, access);
  if (!root.ok || root.shown !== path || root.kind !== 'code' || titlesOnlyAt(root.path, access))
    return {
      state: 'none',
      problem: 'Check the local Git folder and its file access in Settings.'
    };
  const saved = await savedFor(path, root.path);
  if (!saved) return { state: 'none', problem: 'Check the original Git folder and try again.' };
  const read = readRepoConfig(root.path);
  if (action === 'forget' && revision && saved.approved?.revision === revision) {
    await mem.db.query("delete from settings where key=$1 and value->'approved'->>'revision'=$2", [
      savedKey(path),
      revision
    ]);
    await logApproval(null, 'development-environment', 'revoked', 'folder');
    return reviewRepository(path, 'inspect');
  }
  if (!read)
    return saved.approved
      ? {
          state: 'applied',
          ...saved.approved,
          problem: 'The file is no longer here. Your last approved settings are still saved.'
        }
      : { state: 'none' };
  if ('problem' in read)
    return {
      state: 'blocked',
      ...read,
      previousRevision: saved.approved?.revision,
      previous: saved.approved?.config
    };
  if (read.revision === saved.approved?.revision) return { state: 'applied', ...read };
  const pending: RepoReview = {
    state: saved.deferred === read.revision ? 'deferred' : 'pending',
    ...read,
    previousRevision: saved.approved?.revision,
    previous: saved.approved?.config
  };
  if (action === 'inspect') return pending;
  // The request contains only the version the person saw. Never save a client-supplied command.
  if (!revision || read.revision !== revision || action === 'forget')
    return {
      ...pending,
      state: 'pending',
      problem: 'The file changed. Review the latest settings before applying.'
    };
  if (action === 'defer') {
    // A simultaneous revoke must not be undone by dismissing a stale card.
    await mem.db.query(
      `insert into settings (key,value) values ($1,$2::jsonb)
       on conflict (key) do update set value=case
         when settings.value->>'identity'=excluded.value->>'identity'
         then settings.value || excluded.value else excluded.value end`,
      [savedKey(path), JSON.stringify({ identity: saved.identity, deferred: revision })]
    );
    return { ...pending, state: 'deferred' };
  }
  const next: Saved = {
    identity: saved.identity,
    project: path,
    isolated: true,
    approved: read,
    development: repoDevelopment(read.config)
  };
  await mem.setSetting(savedKey(path), next);
  await logApproval(null, 'development-environment', 'allowed', 'folder');
  record('chat.environment', { phase: 'discover', outcome: 'ready' });
  return { state: 'applied', ...read };
}

// Only the linked project may supply copies. A changed file pauses new copies until
// the next review, even though the previous launch commands stay available.
export async function approvedCopies(chat: string, source: string) {
  const mem = await memory();
  const access = await mem.getSetting<AccessChoice>('access');
  if (
    !access?.liveReads ||
    !access.liveWrites ||
    access.privateMode ||
    titlesOnlyAt(source, access)
  )
    return;
  const root = addable(source, access);
  if (!root.ok || root.kind !== 'code' || root.path !== source) return;
  const saved = await savedFor(root.shown, source);
  const candidate = saved?.approved;
  const files = candidate?.config.worktree?.copyFiles;
  if (!candidate || !files?.length) return;
  const { registeredProject } = await import('./projects.ts');
  if (
    !(await registeredProject(root.shown)) ||
    (await mem.getSetting<string>(projectKey(chat))) !== root.shown
  )
    return;
  const live = readRepoConfig(source);
  if (live && 'revision' in live && live.revision === candidate.revision)
    return { files, revision: live.revision, baseBranch: candidate.config.worktree?.baseBranch };
}
