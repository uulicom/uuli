import * as gh from '../github.ts';
import type { Operations } from './types.ts';
export function gitHub(repo: string): Operations {
  const [owner, name] = repo.split('/');
  return {
    authStatus: () => gh.account(),
    async tip(base) {
      const result = JSON.parse(
        await gh.forgeOutput('gh', [
          'api',
          'repos/' + repo + '/git/ref/heads/' + encodeURIComponent(base)
        ])
      );
      return result.ref === 'refs/heads/' + base && result.object?.type === 'commit'
        ? result.object.sha
        : '';
    },
    destination: () => gh.destination(repo),
    compareBase: (base, parent) => gh.compareBase(repo, base, parent),
    createReview: (branch, base, sha, title) => gh.openPull(repo, branch, base, sha, title),
    getChecks: (j) => gh.viewPull(j),
    merge: (j) => gh.mergePull(j),
    async listReviewThreads(j) {
      const result = await gh.forgeOutput('gh', [
        'api',
        'graphql',
        '-F',
        'owner=' + owner,
        '-F',
        'name=' + name,
        '-F',
        'number=' + j.number,
        '-f',
        'query=query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:100){nodes{id isResolved isOutdated path comments(last:1){nodes{body}}}}}}}'
      ]);
      const threads: {
        id: string;
        isResolved: boolean;
        isOutdated: boolean;
        path: string;
        comments: { nodes: { body: string }[] };
      }[] = JSON.parse(result).data.repository.pullRequest.reviewThreads.nodes;
      return threads
        .filter((t) => !t.isResolved && !t.isOutdated && t.comments.nodes.length)
        .map((t) => ({ id: t.id, path: t.path, body: t.comments.nodes[0].body }));
    },
    async failureLog(j) {
      const jobs: { id: number; conclusion: string; head_sha: string }[] = JSON.parse(
        await gh.forgeOutput('gh', [
          'api',
          'repos/' + repo + '/commits/' + j.sha + '/check-runs?per_page=100',
          '--jq',
          '.check_runs | map({id,conclusion,head_sha})'
        ])
      );
      const job = jobs.find(
        (r) =>
          r.head_sha === j.sha &&
          ['failure', 'timed_out'].includes(r.conclusion) &&
          Number.isSafeInteger(r.id)
      );
      if (!job) throw Error('No failed job');
      return gh.forgeOutput('gh', [
        'run',
        'view',
        '--job',
        String(job.id),
        '-R',
        repo,
        '--log-failed'
      ]);
    }
  };
}
