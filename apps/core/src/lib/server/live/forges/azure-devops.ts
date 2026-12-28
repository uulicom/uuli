import { createHash } from 'node:crypto';
import * as transport from '../github.ts';
import { type Operations, requireMatch, summary } from './types.ts';
import { validRef } from '../repo.ts';
type PR = {
  pullRequestId: number;
  repository: { name: string; project: { name: string } };
  status: string;
  isDraft: boolean;
  forkSource?: unknown;
  sourceRefName: string;
  targetRefName: string;
  lastMergeSourceCommit?: { commitId: string };
  lastMergeCommit?: { commitId: string };
  mergeStatus: string;
  reviewers?: { vote: number; isRequired?: boolean }[];
};
type Policy = {
  status: string;
  configuration?: { type?: { displayName?: string } };
  context?: { buildId?: number };
};
const branch = (name: string) => name?.replace(/^refs\/heads\//, '');
export function azureView(r: PR, checks: Policy[]) {
  return {
    number: r.pullRequestId,
    headRefOid: r.lastMergeSourceCommit?.commitId ?? '',
    headRefName: branch(r.sourceRefName),
    baseRefName: branch(r.targetRefName),
    state: r.status === 'active' ? 'OPEN' : r.status === 'completed' ? 'MERGED' : 'CLOSED',
    mergeCommit: { oid: r.lastMergeCommit?.commitId ?? '' },
    isCrossRepository: !!r.forkSource,
    isDraft: r.isDraft !== false,
    mergeStateStatus:
      r.mergeStatus === 'succeeded' ? 'CLEAN' : r.mergeStatus === 'conflicts' ? 'DIRTY' : 'UNKNOWN',
    reviewDecision: r.reviewers?.some((u) => u.vote < 0)
      ? 'CHANGES_REQUESTED'
      : r.reviewers?.some((u) => u.isRequired && !(u.vote > 0))
        ? 'REVIEW_REQUIRED'
        : '',
    statusCheckRollup: checks.map((p) => ({
      ...summary(p.status),
      name: p.configuration?.type?.displayName
    }))
  };
}
export function azure(repo: string): Operations {
  const parts = repo.split('/'),
    project = parts.at(-3)!,
    name = parts.at(-1)!,
    org = 'https://' + parts.slice(0, -3).join('/');
  const cmd = async <T>(...args: string[]): Promise<T> =>
    JSON.parse(
      await transport.forgeOutput('az', [
        ...args,
        '--org',
        org,
        '--output',
        'json',
        '--only-show-errors'
      ])
    );
  const repos = ['--project', project, '--repository', name];
  // All writes and identity checks use one Azure CLI login. Do not fall
  // through to a separate PAT or machine-wide Git credential helper.
  const root = org + '/' + project + '/_apis/';
  const pulls = root + 'git/repositories/' + name + '/pullrequests';
  const rest = async <T>(url: string, method = 'GET', body?: object): Promise<T> =>
    JSON.parse(
      await transport.forgeOutput('az', [
        'rest',
        '--method',
        method,
        '--url',
        url,
        '--resource',
        '499b84ac-1321-427f-aa17-267ca6975798',
        '--output',
        'json',
        '--only-show-errors',
        ...(body ? ['--body', JSON.stringify(body)] : [])
      ])
    );
  const check = (r: PR) => {
    requireMatch(
      r.repository.name === name && r.repository.project.name === project && !r.forkSource
    );
    return r;
  };
  const get = async (n: number) =>
    check(await cmd<PR>('repos', 'pr', 'show', '--id', String(n), '--detect', 'false'));
  const policies = (n: number) =>
    cmd<Policy[]>('repos', 'pr', 'policy', 'list', '--id', String(n), '--detect', 'false');
  return {
    async authStatus() {
      const u = await rest<{ authenticatedUser: { id: string }; authorizedUser: { id: string } }>(
        org + '/_apis/connectionData?api-version=7.1-preview.1'
      );
      const id = u.authenticatedUser?.id;
      requireMatch(
        /^[0-9a-f-]{36}$/i.test(id) && !/^0[-0]+$/.test(id) && id === u.authorizedUser?.id
      );
      return createHash('sha256')
        .update(JSON.stringify([org, id]))
        .digest('hex');
    },
    async destination() {
      const p = await cmd<{ name: string; defaultBranch: string }>('repos', 'show', ...repos);
      const b = branch(p.defaultBranch);
      requireMatch(p.name === name && validRef(b));
      return b;
    },
    async tip(base) {
      const { value } = await rest<{ value: { name: string; objectId: string }[] }>(
        root +
          'git/repositories/' +
          name +
          '/refs?filter=' +
          encodeURIComponent('heads/' + base) +
          '&api-version=7.1'
      );
      return value.find((item) => item.name === 'refs/heads/' + base)?.objectId ?? '';
    },
    async compareBase(base, parent) {
      const params = new URLSearchParams({
        baseVersion: parent,
        baseVersionType: 'commit',
        targetVersion: base,
        targetVersionType: 'branch',
        $top: '1',
        'api-version': '7.1'
      });
      const d = await rest<{ commonCommit: string }>(
        root + 'git/repositories/' + name + '/diffs/commits?' + params
      );
      return d.commonCommit === parent;
    },
    async createReview(head, base, sha, title) {
      const rows = await cmd<PR[]>(
        'repos',
        'pr',
        'list',
        ...repos,
        '--source-branch',
        head,
        '--status',
        'active'
      );
      requireMatch(rows.length < 2);
      const p = check(
        rows[0] ??
          (await rest<PR>(pulls + '?api-version=7.1', 'POST', {
            sourceRefName: 'refs/heads/' + head,
            targetRefName: 'refs/heads/' + base,
            title
          }))
      );
      requireMatch(
        Number.isSafeInteger(p.pullRequestId) &&
          branch(p.sourceRefName) === head &&
          branch(p.targetRefName) === base &&
          p.lastMergeSourceCommit?.commitId === sha
      );
      return p.pullRequestId;
    },
    async getChecks(j) {
      const p = await get(j.number);
      return azureView(p, p.status === 'active' ? await policies(j.number) : []);
    },
    async listReviewThreads(j) {
      const r = await rest<{
        value: {
          id: number;
          status: string;
          isDeleted: boolean;
          threadContext?: { filePath?: string };
          comments: { content: string; isDeleted: boolean }[];
        }[];
      }>(pulls + '/' + j.number + '/threads?api-version=7.1');
      return r.value.flatMap((t) => {
        const c = t.comments.findLast((c) => !c.isDeleted);
        return !t.isDeleted && t.status === 'active' && c
          ? [{ id: String(t.id), path: t.threadContext?.filePath ?? 'Review', body: c.content }]
          : [];
      });
    },
    async failureLog(j) {
      const policy = (await policies(j.number)).find(
        (p) => summary(p.status).conclusion === 'FAILURE' && p.context?.buildId
      );
      const id = policy?.context?.buildId;
      requireMatch(Number.isSafeInteger(id));
      const build = root + 'build/builds/' + id;
      const timeline = await rest<{ records: { result: string; log?: { id: number } }[] }>(
        build + '/timeline?api-version=7.1'
      );
      const log = timeline.records.find((r) => r.result === 'failed' && r.log)?.log?.id;
      requireMatch(Number.isSafeInteger(log));
      const result = await rest<{ value: string[] }>(
        build + '/logs/' + log + '?api-version=7.1&$format=json'
      );
      return result.value.join('\n');
    },
    async merge(j) {
      const p = check(
        await rest<PR>(pulls + '/' + j.number + '?api-version=7.1', 'PATCH', {
          status: 'completed',
          lastMergeSourceCommit: { commitId: j.sha },
          completionOptions: { bypassPolicy: false, deleteSourceBranch: false }
        })
      );
      requireMatch(
        p.pullRequestId === j.number &&
          p.status === 'completed' &&
          p.lastMergeSourceCommit?.commitId === j.sha
      );
      return { sha: p.lastMergeCommit?.commitId };
    }
  };
}
