import { githubRepo } from './pull-policy.ts';

export const remoteActions = [
  'remote_status',
  'branches',
  'open_pulls',
  'resolve',
  'fetch'
] as const;
export interface RemoteQuery {
  action: (typeof remoteActions)[number];
  branch?: string;
  number?: number;
  expectedSha?: string;
  page?: number;
}

const sha = (s: unknown): s is string => typeof s === 'string' && /^[a-f0-9]{40}$/.test(s);
function branch(s: unknown): s is string {
  return (
    typeof s === 'string' &&
    /^[\w][\w./-]{0,199}$/.test(s) &&
    !s.includes('..') &&
    !s.endsWith('.') &&
    !s.split('/').some((part) => !part || part.startsWith('.') || part.endsWith('.lock')) &&
    !/^(HEAD$|refs\/)|(?:gh[pousr]_|github_pat_|sk-)[\w-]{12,}/i.test(s)
  );
}
function positive(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && n <= 2147483647;
}

export function validRemoteQuery(q: RemoteQuery) {
  if (!remoteActions.includes(q.action)) return false;
  const list = q.action === 'branches' || q.action === 'open_pulls';
  if (q.page !== undefined && (!list || !positive(q.page) || q.page > 1000)) return false;
  if (q.action === 'fetch' ? !sha(q.expectedSha) : q.expectedSha !== undefined) return false;
  if (q.branch !== undefined && !branch(q.branch)) return false;
  if (q.number !== undefined && !positive(q.number)) return false;
  if (q.action === 'remote_status') return q.number === undefined;
  if (list) return q.branch === undefined && q.number === undefined;
  return (q.branch === undefined) !== (q.number === undefined);
}

// The transport sees only paths built here. Never return raw CLI output, links or PR prose.
interface Transport {
  get: (path: string, projection: string) => Promise<unknown>;
  local: (ref: string) => Promise<string | null>;
  fetchCommit: (sha: string) => Promise<string>;
  current: () => Promise<boolean>;
}

const pullFields =
  '{number,state,base:.base.repo.full_name,target:.base.ref,source:.head.repo.full_name,branch:.head.ref,sha:.head.sha}';

function pull(value: unknown, repo: string) {
  const p = value as Record<string, unknown> | null;
  if (
    !p ||
    p.state !== 'open' ||
    !positive(p.number) ||
    typeof p.base !== 'string' ||
    p.base.toLowerCase() !== repo.toLowerCase() ||
    !sha(p.sha)
  )
    throw Error();
  const fork = typeof p.source !== 'string' || p.source.toLowerCase() !== repo.toLowerCase();
  return {
    number: p.number,
    target: branch(p.target) ? p.target : null,
    branch: !fork && branch(p.branch) ? p.branch : null,
    sha: p.sha,
    fork
  };
}

export async function remoteQuery(repo: string, q: RemoteQuery, io: Transport) {
  if (githubRepo('https://github.com/' + repo) !== repo || !validRemoteQuery(q)) throw Error();
  const check = async () => {
    if (!(await io.current())) throw Error();
  };
  const get = async (suffix: string, projection: string) => {
    await check();
    return io.get('repos/' + repo + suffix, projection);
  };
  const info = (await get('', '{full_name,default_branch}')) as Record<string, unknown>;
  if (typeof info?.full_name !== 'string' || info.full_name.toLowerCase() !== repo.toLowerCase())
    throw Error();

  if (q.action === 'branches' || q.action === 'open_pulls') {
    const page = q.page ?? 1;
    const pulls = q.action === 'open_pulls';
    const rows = await get(
      (pulls ? '/pulls?state=open&' : '/branches?') + 'per_page=50&page=' + page,
      pulls ? '[.[] | ' + pullFields + ']' : '[.[] | {name,sha:.commit.sha}]'
    );
    if (!Array.isArray(rows) || rows.length > 50) throw Error();
    const items = rows.map((row) => {
      if (pulls) return pull(row, repo);
      if (!sha(row?.sha)) throw Error();
      return { branch: branch(row.name) ? row.name : null, sha: row.sha };
    });
    await check();
    return { repo, page, items, ...(rows.length === 50 && page < 1000 && { nextPage: page + 1 }) };
  }

  const resolve = async () => {
    if (q.number !== undefined) {
      const pr = pull(await get('/pulls/' + q.number, pullFields), repo);
      if (pr.number !== q.number || pr.fork || !pr.branch) throw Error();
      return pr;
    }
    const name = q.branch ?? info.default_branch;
    if (!branch(name)) throw Error();
    const ref = (await get(
      '/git/ref/heads/' + name,
      '{ref,sha:.object.sha,type:.object.type}'
    )) as Record<string, unknown> | null;
    if (ref?.ref !== 'refs/heads/' + name || ref.type !== 'commit' || !sha(ref.sha)) throw Error();
    return { branch: name, sha: ref.sha };
  };
  const head = await resolve();
  await check();
  if (q.action === 'remote_status') {
    const local = async (ref: string) => {
      const value = (await io.local(ref))?.trim();
      return sha(value) ? value : null;
    };
    const checkout = await local('HEAD');
    const tracking = await local('refs/remotes/origin/' + head.branch);
    await check();
    return {
      repo,
      ...head,
      checkout,
      tracking,
      trackingState: !tracking ? 'unavailable' : tracking === head.sha ? 'current' : 'stale'
    };
  }
  if (q.action === 'resolve') return { repo, ...head };
  if (head.sha !== q.expectedSha) return { moved: true };
  // A moving ref must never select a different object for the approved download.
  if ((await io.fetchCommit(head.sha)) !== head.sha) throw Error();
  const after = await resolve();
  await check();
  if (after.sha !== head.sha || after.branch !== head.branch) return { moved: true };
  return { repo, ...head, fetched: true };
}
