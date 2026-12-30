import assert from 'node:assert/strict';
import { test, mock } from 'node:test';
import { useThrowawayHome } from './home.ts';
import { detect, reviewURL } from '../src/lib/chats/forge.ts';
import { nextState } from '../src/lib/server/live/pull-policy.ts';
import type { PullStatus } from '../src/lib/chats/pull-status.ts';
useThrowawayHome('forges');
const sha = '1'.repeat(40);
const job: PullStatus = {
  repo: 'gitlab.company.test/team/api',
  number: 4,
  sha,
  base: 'main',
  branch: 'feat/one',
  state: 'confirming',
  until: 1,
  merge: true
};
const calls: string[][] = [];
let replies: unknown[] = [];
const gh = await import('../src/lib/server/live/github.ts');
mock.module('../src/lib/server/live/github.ts', {
  namedExports: {
    ...gh,
    forgeOutput: async (tool: string, args: string[]) => {
      calls.push([tool, ...args]);
      if (!replies.length) throw Error('Unexpected call');
      return JSON.stringify(replies.shift());
    }
  }
});
const { forge } = await import('../src/lib/server/live/forges/index.ts');
test('detects nested hosts and Azure clone URLs without accepting user info, flags or traversal', () => {
  assert.equal(detect('git@github.com:team/test.git'), 'team/test');
  assert.equal(detect('git@gitlab.company.test:team/api.git'), job.repo);
  assert.equal(detect('ssh://git@gitlab.com/team/work/app.git'), 'gitlab.com/team/work/app');
  assert.equal(
    detect('git@ssh.dev.azure.com:v3/org/project/code'),
    'dev.azure.com/org/project/_git/code'
  );
  assert.equal(
    detect('https://org.visualstudio.com/project/_git/code'),
    'org.visualstudio.com/project/_git/code'
  );
  assert.equal(reviewURL(job.repo, 4), 'https://gitlab.company.test/team/api/-/merge_requests/4');
  for (const s of [
    'https://x:y@gitlab.com/t/p',
    'git@-host.com:x/y',
    'https://gitlab.com/a/../b',
    'https://github.com/a/b?token=x',
    'https://dev.azure.com/a/project/b',
    'https://gitlab.com/a/b\nhttps://github.com/a/b'
  ])
    assert.equal(detect(s), undefined);
});
test('GitLab routes through glab to the approved host and pins the MR revision', async () => {
  const a = forge(job.repo);
  const mr = {
    iid: 4,
    sha,
    state: 'opened',
    source_branch: job.branch,
    target_branch: 'main',
    source_project_id: 7,
    target_project_id: 7,
    draft: false,
    detailed_merge_status: 'mergeable',
    head_pipeline: { id: 1, sha, status: 'success' }
  };
  calls.length = 0;
  replies = [
    [mr],
    mr,
    { ...mr, head_pipeline: { sha: 'old', status: 'success' } },
    [
      { id: '1', notes: [{ resolvable: true, resolved: false, body: 'fix' }] },
      { id: '2', notes: [{ resolvable: true, resolved: true, body: 'old' }] }
    ],
    { state: 'merged', merge_commit_sha: sha }
  ];
  assert.equal(await a.createReview(job.branch, 'main', sha, 'One'), 4);
  assert.equal(nextState(job, await a.getChecks(job)), 'merge');
  assert.equal(nextState(job, await a.getChecks(job)), 'waiting');
  assert.deepEqual(await a.listReviewThreads(job), [{ id: '1', body: 'fix', path: 'Review' }]);
  assert.deepEqual(await a.merge(job), { sha });
  assert.ok(
    calls.every(
      (c) =>
        c[0] === 'glab' && c[3] === 'gitlab.company.test' && c[4].startsWith('projects/team%2Fapi/')
    )
  );
  assert.ok(calls.at(-1)?.includes('sha=' + sha));
});
test('Azure checks require same repo, source and target. Votes and failing policies block merge', async () => {
  const j = { ...job, repo: 'dev.azure.com/company/group/_git/thing' };
  const a = forge(j.repo);
  const pr = {
    pullRequestId: 4,
    sourceRefName: 'refs/heads/' + j.branch,
    targetRefName: 'refs/heads/main',
    lastMergeSourceCommit: { commitId: sha },
    status: 'active',
    isDraft: false,
    mergeStatus: 'succeeded',
    repository: { name: 'thing', project: { name: 'group' } }
  };
  calls.length = 0;
  replies = [
    [],
    pr,
    pr,
    [{ status: 'rejected' }],
    { ...pr, reviewers: [{ vote: -10 }] },
    [{ status: 'approved' }],
    { ...pr, forkSource: {} },
    { value: [{ id: 5, status: 'active', comments: [{ content: 'adjust tests' }] }] }
  ];
  assert.equal(await a.createReview(j.branch, j.base, j.sha, 'Feature'), 4);
  assert.equal(nextState(j, await a.getChecks(j)), 'failed');
  assert.equal(nextState(j, await a.getChecks(j)), 'review');
  await assert.rejects(a.getChecks(j));
  assert.deepEqual(await a.listReviewThreads(j), [
    { id: '5', path: 'Review', body: 'adjust tests' }
  ]);
  assert.ok(
    calls.every(
      (c) =>
        c[0] === 'az' &&
        c.some(
          (value) =>
            value === 'https://dev.azure.com/company' ||
            value.startsWith('https://dev.azure.com/company/')
        )
    )
  );
});
test('changed, forged and duplicated excerpt selections fail before sending', async () => {
  const { excerpt, pickedFeedback } = await import('../src/lib/server/live/review-feedback.ts');
  const r = excerpt('one', 'file.ts', '\x1b[31mHello\x1b[0m');
  assert.equal(pickedFeedback([r], [r.id]), 'file.ts\nHello');
  assert.throws(() => pickedFeedback([r], [r.id, r.id]));
  assert.throws(() => pickedFeedback([excerpt('one', 'file.ts', 'Changed')], [r.id]));
});
test('Azure requires a matching organization identity and pins the completion commit', async () => {
  const j = { ...job, repo: 'dev.azure.com/company/group/_git/thing' };
  const a = forge(j.repo);
  const id = '12345678-1234-1234-1234-123456789abc';
  calls.length = 0;
  replies = [
    { authenticatedUser: { id }, authorizedUser: { id: 'other' } },
    { authenticatedUser: { id }, authorizedUser: { id } },
    {
      pullRequestId: 4,
      repository: { name: 'thing', project: { name: 'group' } },
      status: 'completed',
      lastMergeSourceCommit: { commitId: sha }
    }
  ];
  await assert.rejects(a.authStatus());
  assert.match(await a.authStatus(), /^[a-f0-9]{64}$/);
  await a.merge(j);
  const last = calls.at(-1)!;
  assert.ok(last.includes('PATCH'));
  const body = JSON.parse(last[last.indexOf('--body') + 1]);
  assert.equal(body.completionOptions.bypassPolicy, false);
  assert.equal(body.lastMergeSourceCommit.commitId, sha);
});

test('the mobile comparison checks the exact approved destination for each code host', async () => {
  const branch = 'release/next';
  const ref = 'refs/heads/' + branch;
  replies = [
    { ref, object: { type: 'commit', sha } },
    { commit: { id: sha } },
    {
      value: [
        { name: ref + '2', objectId: 'other' },
        { name: ref, objectId: sha }
      ]
    }
  ];
  calls.length = 0;
  for (const repo of ['team/test', job.repo, 'dev.azure.com/company/group/_git/thing'])
    assert.equal(await forge(repo).tip(branch), sha);
  assert.deepEqual(
    calls.map((c) => c[0]),
    ['gh', 'glab', 'az']
  );
  assert.ok(calls.every((c) => c.some((arg) => arg.includes('release%2Fnext'))));
});

test('Azure accepts its organization prefix but no password or unrelated user', () => {
  for (const repo of [
    'dev.azure.com/myorg/myproj/_git/myrepo',
    'myorg.visualstudio.com/myproj/_git/myrepo'
  ]) {
    assert.equal(detect('https://myorg@' + repo), repo);
    assert.equal(detect('https://user:secret@' + repo), undefined);
    assert.equal(detect('https://other@' + repo), undefined);
  }
  assert.equal(detect('https://user@github.com/team/app'), undefined);
});

test('GitLab ancestry is independent of the number of containing branches', async () => {
  const gitlab = forge(job.repo);
  replies = [{ id: sha }, { id: '2'.repeat(40) }];
  assert.equal(await gitlab.compareBase('main', sha), true);
  assert.equal(await gitlab.compareBase('release/next', sha), false);
  assert.equal(
    calls.at(-1)?.[4],
    'projects/team%2Fapi/repository/merge_base?refs[]=' + sha + '&refs[]=release%2Fnext'
  );
});
