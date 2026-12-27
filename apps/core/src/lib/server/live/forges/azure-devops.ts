import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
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
  const invoke = <T>(resource: string, n: number, ...args: string[]) =>
    cmd<T>(
      'devops',
      'invoke',
      '--area',
      'git',
      '--resource',
      resource,
      '--route-parameters',
      'project=' + project,
      'repositoryId=' + name,
      'pullRequestId=' + n,
      '--api-version',
      '7.1',
      ...args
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
      const u = await transport.forgeOutput('az', [
        'account',
        'show',
        '--query',
        '[tenantId,user.name]',
        '-o',
        'json'
      ]);
      const [tenant, login] = JSON.parse(u);
      requireMatch(tenant && login);
      return createHash('sha256')
        .update(JSON.stringify([tenant, login]))
        .digest('hex');
    },
    async destination() {
      const p = await cmd<{ name: string; defaultBranch: string }>('repos', 'show', ...repos);
      const b = branch(p.defaultBranch);
      requireMatch(p.name === name && validRef(b));
      return b;
    },
    async compareBase(base, parent) {
      const d = await cmd<{ commonCommit: string }>(
        'devops',
        'invoke',
        '--area',
        'git',
        '--resource',
        'diffs',
        '--route-parameters',
        'project=' + project,
        'repositoryId=' + name,
        '--query-parameters',
        'baseVersion=' + parent,
        'baseVersionType=commit',
        'targetVersion=' + base,
        'targetVersionType=branch',
        '$top=1',
        '--api-version',
        '7.1'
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
          (await cmd<PR>(
            'repos',
            'pr',
            'create',
            ...repos,
            '--source-branch',
            head,
            '--target-branch',
            base,
            '--title',
            title
          ))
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
      const r = await invoke<{
        value: {
          id: number;
          status: string;
          isDeleted: boolean;
          threadContext?: { filePath?: string };
          comments: { content: string; isDeleted: boolean }[];
        }[];
      }>('pullRequestThreads', j.number);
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
      const route = [
        '--route-parameters',
        'project=' + project,
        'buildId=' + id,
        '--api-version',
        '7.1'
      ];
      const timeline = await cmd<{ records: { result: string; log?: { id: number } }[] }>(
        'devops',
        'invoke',
        '--area',
        'build',
        '--resource',
        'timeline',
        ...route
      );
      const log = timeline.records.find((r) => r.result === 'failed' && r.log)?.log?.id;
      requireMatch(Number.isSafeInteger(log));
      const result = await cmd<{ value: string[] }>(
        'devops',
        'invoke',
        '--area',
        'build',
        '--resource',
        'logs',
        '--route-parameters',
        'project=' + project,
        'buildId=' + id,
        'logId=' + log,
        '--api-version',
        '7.1'
      );
      return result.value.join('\n');
    },
    async merge(j) {
      // The regular CLI complete command cannot pin a source commit. Use the same
      // login and supply the expected revision to the atomic completion endpoint.
      const dir = await mkdtemp(join(tmpdir(), 'uuli-complete-'));
      try {
        const body = join(dir, 'request.json');
        await writeFile(
          body,
          JSON.stringify({
            status: 'completed',
            lastMergeSourceCommit: { commitId: j.sha },
            completionOptions: { bypassPolicy: false, deleteSourceBranch: false }
          }),
          { mode: 0o600, flag: 'wx' }
        );
        const p = check(
          await invoke<PR>('pullRequests', j.number, '--http-method', 'PATCH', '--in-file', body)
        );
        requireMatch(p.status === 'completed' && p.lastMergeSourceCommit?.commitId === j.sha);
        return { sha: p.lastMergeCommit?.commitId };
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }
  };
}
