import { createHash } from 'node:crypto';
import { checkoutIdentity } from '../live/checkout-identity.ts';
import { commonDir } from '../live/worktree.ts';
import type { LiveTurn } from '../live/turn.ts';
import type { LiveLine } from '../live/lines.ts';
import type { Revision } from './revisions.ts';
import { githubRepo } from '../live/pull-policy.ts';
import { WorkflowError } from './errors.ts';

// The discovery tool downloads objects without changing tracking refs. Keep
// only the last gated result for each parent, project and exact query.
type Remote = Extract<Revision, { kind: 'remote' | 'pull' }>;
type Evidence = { repo: string; sha: string; repository: string };
const latest = new Map<string, Evidence>();
const key = (parent: string, source: string, id: string | number) =>
  JSON.stringify([parent, source, id]);

export function repositoryIdentity(source: string, common = commonDir(source)) {
  const root = checkoutIdentity(source);
  const git = common && checkoutIdentity(common);
  if (!root || !git || commonDir(source) !== common) throw new WorkflowError('permission_denied');
  return createHash('sha256')
    .update(JSON.stringify([source, root, common, git]))
    .digest('hex');
}

export function observeDiscovery(
  turn: LiveTurn,
  query: unknown,
  lines: LiveLine[],
  identify = repositoryIdentity
) {
  if (!query || typeof query !== 'object' || !turn.chat) return;
  const { action, branch, number } = query as {
    action?: unknown;
    branch?: unknown;
    number?: unknown;
  };
  if (action !== 'resolve' && action !== 'fetch') return;
  const id = number ?? branch;
  const parent = turn.teamWorker?.run.parent_chat_id ?? turn.chat;
  const source = turn.write?.session?.worktree?.source ?? turn.project;
  if (!source || (typeof id !== 'string' && typeof id !== 'number')) return;
  const k = key(parent, source, id);
  latest.delete(k);
  if (
    turn.closed ||
    turn.signal.aborted ||
    lines.length !== 1 ||
    lines[0].cite !== 'repo:github#' + action ||
    !lines[0].passage
  )
    return;
  try {
    const data = JSON.parse(lines[0].passage.passage);
    if (
      typeof data.repo !== 'string' ||
      githubRepo('https://github.com/' + data.repo) !== data.repo ||
      typeof data.sha !== 'string' ||
      !/^[a-f0-9]{40}$/.test(data.sha) ||
      (action === 'fetch' &&
        (data.fetched !== true || data.sha !== (query as { expectedSha?: string }).expectedSha)) ||
      (typeof id === 'number'
        ? data.number !== id || data.fork !== false
        : data.branch !== id || data.number !== undefined)
    )
      return;
    const repository = identify(source);
    if (!turn.closed && !turn.signal.aborted) {
      if (latest.size >= 512) latest.delete(latest.keys().next().value!);
      latest.set(k, { repo: data.repo, sha: data.sha, repository });
    }
  } catch {
    // An incomplete or withheld result cannot identify a revision.
  }
}

export function requireDiscovery(parent: string, source: string, pin: Remote, repository: string) {
  const match = latest.get(key(parent, source, pin.kind === 'remote' ? pin.branch : pin.number));
  if (!match || match.sha !== pin.sha || match.repository !== repository)
    throw new WorkflowError(
      'permission_denied',
      'This GitHub revision has no matching verified result for this project.',
      'Use the exact SHA from an approved resolve or fetch in this chat or its team. Respect refusals.'
    );
  return match.repo;
}
