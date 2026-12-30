import * as transport from '../github.ts';
import { type Operations, requireMatch, summary } from './types.ts';
import { validRef } from '../repo.ts';

interface MR {
  iid: number;
  sha: string;
  source_branch: string;
  target_branch: string;
  source_project_id: number;
  target_project_id: number;
  state: string;
  draft: boolean;
  detailed_merge_status: string;
  merge_commit_sha?: string;
  head_pipeline?: { id: number; sha: string; status: string };
}
export function gitlabView(m: MR) {
  const status = m.detailed_merge_status;
  return {
    number: m.iid,
    headRefName: m.source_branch,
    headRefOid: m.sha,
    baseRefName: m.target_branch,
    state: m.state === 'opened' ? 'OPEN' : m.state === 'merged' ? 'MERGED' : 'CLOSED',
    mergeCommit: { oid: m.merge_commit_sha ?? '' },
    isCrossRepository: !m.source_project_id || m.source_project_id !== m.target_project_id,
    isDraft: m.draft !== false,
    reviewDecision: ['not_approved', 'discussions_not_resolved', 'requested_changes'].includes(
      status
    )
      ? 'CHANGES_REQUESTED'
      : '',
    mergeStateStatus:
      status === 'mergeable' ? 'CLEAN' : status === 'conflict' ? 'DIRTY' : 'UNKNOWN',
    statusCheckRollup: m.head_pipeline?.sha === m.sha ? [summary(m.head_pipeline.status)] : []
  };
}
export function gitLab(repo: string): Operations {
  const [host, ...parts] = repo.split('/'),
    path = parts.join('/'),
    prefix = 'projects/' + encodeURIComponent(path);
  const call = (route: string, ...args: string[]) =>
    transport.forgeOutput('glab', ['api', '--hostname', host, route, ...args]);
  const read = async <T>(route = '', ...args: string[]): Promise<T> =>
    JSON.parse(await call(prefix + route, ...args));
  const get = (n: number) => read<MR>('/merge_requests/' + n);
  return {
    async authStatus() {
      const u = JSON.parse(await call('user'));
      requireMatch(Number.isSafeInteger(u.id));
      return String(u.id);
    },
    async destination() {
      const p = await read<{
        path_with_namespace: string;
        default_branch: string;
        archived: boolean;
      }>();
      requireMatch(p.path_with_namespace === path && !p.archived && validRef(p.default_branch));
      return p.default_branch;
    },
    async tip(base) {
      return (
        await read<{ commit: { id: string } }>('/repository/branches/' + encodeURIComponent(base))
      ).commit.id;
    },
    async compareBase(base, parent) {
      const common = await read<{ id: string }>(
        '/repository/merge_base?refs[]=' +
          encodeURIComponent(parent) +
          '&refs[]=' +
          encodeURIComponent(base)
      );
      return common.id === parent;
    },
    async createReview(branch, base, sha, title) {
      const rows = await read<MR[]>(
        '/merge_requests?state=opened&source_branch=' + encodeURIComponent(branch)
      );
      requireMatch(rows.length < 2);
      const m =
        rows[0] ??
        (await read<MR>(
          '/merge_requests',
          '-X',
          'POST',
          '-f',
          'source_branch=' + branch,
          '-f',
          'target_branch=' + base,
          '-f',
          'title=' + title
        ));
      requireMatch(
        m.sha === sha &&
          m.source_branch === branch &&
          m.target_branch === base &&
          m.source_project_id === m.target_project_id &&
          Number.isSafeInteger(m.iid)
      );
      return m.iid;
    },
    async getChecks(j) {
      return gitlabView(await get(j.number));
    },
    async listReviewThreads(j) {
      const discussions = await read<
        {
          id: string;
          notes: {
            body: string;
            resolvable: boolean;
            resolved: boolean;
            position?: { new_path: string };
          }[];
        }[]
      >('/merge_requests/' + j.number + '/discussions?per_page=100');
      return discussions.flatMap((d) => {
        const n = d.notes.findLast((n) => n.resolvable && !n.resolved);
        return n ? [{ id: d.id, body: n.body, path: n.position?.new_path ?? 'Review' }] : [];
      });
    },
    async failureLog(j) {
      const m = await get(j.number);
      requireMatch(m.head_pipeline?.sha === j.sha && Number.isSafeInteger(m.head_pipeline.id));
      const jobs = await read<{ id: number }[]>(
        '/pipelines/' + m.head_pipeline.id + '/jobs?scope=failed'
      );
      requireMatch(Number.isSafeInteger(jobs[0]?.id));
      return call(prefix + '/jobs/' + jobs[0].id + '/trace');
    },
    async merge(j) {
      const r = await read<MR>(
        '/merge_requests/' + j.number + '/merge',
        '-X',
        'PUT',
        '-f',
        'sha=' + j.sha
      );
      return r.state === 'merged' ? { sha: r.merge_commit_sha } : null;
    }
  };
}
