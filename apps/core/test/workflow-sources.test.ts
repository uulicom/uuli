import { useTeamGitFixture, recordPresets, scopeFor } from './preset-fixture.ts';
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { useThrowawayHome } from './home.ts';
useThrowawayHome('workflow-sources', { scan: true, tmp: true });
await useTeamGitFixture();
const repo = 'orchard/fruit',
  sha = 'a'.repeat(40);
const pull = {
  number: 7,
  title: 'Fresh fruit',
  body: 'Review the basket',
  author_association: 'MEMBER',
  html_url: 'https://github.com/' + repo + '/pull/7',
  head: { sha, repo: { full_name: repo } }
};
const issue = {
  number: 3,
  title: 'Keep cool',
  html_url: 'https://github.com/' + repo + '/issues/3'
};
const request = { folder: 'orchard', project: '~/Fruit', kind: 'pulls' as const };
const tree = {
  source: '/fixture/Fruit',
  common: '/fixture/Fruit/.git',
  folder: '/fixture/review',
  branch: 'uuli/review',
  initial: 'b'.repeat(40)
};
let origin = repo;
let reads = 0,
  fetches = 0;
const github = await import('../src/lib/server/live/github.ts');
mock.module('../src/lib/server/live/github.ts', {
  exports: {
    ...github,
    verifiedPull: async (r: string, n: number, h: string) => r === repo && n === 7 && h === sha,
    fetchPull: async (common: string, r: string, n: number) => {
      assert.deepEqual([common, r, n], [tree.common, repo, 7]);
      fetches++;
      return sha;
    },
    origin: async () => origin,
    account: async () => 'orchard-user',
    fetchMerge: async (common: string, r: string, commit: string) => {
      assert.deepEqual([common, r], [tree.common, repo]);
      return sha;
    },
    openTickets: async (r: string, pulls: boolean) => {
      assert.equal(r, repo);
      reads++;
      return pulls
        ? [
            pull,
            { ...pull, author_association: 'NONE' },
            { ...pull, head: { sha, repo: { full_name: 'fork/fruit' } } }
          ]
        : [
            issue,
            { ...issue, pull_request: {} },
            { ...issue, html_url: 'https://elsewhere.example/3' }
          ];
    }
  }
});
const work = await import('../src/lib/server/live/worktree.ts');
mock.module('../src/lib/server/live/worktree.ts', {
  exports: {
    ...work,
    inspectProjectGit: async () => (fetches ? sha : null),
    commonDir: () => tree.common
  }
});
const write = await import('../src/lib/server/live/write-scope.ts');
mock.module('../src/lib/server/live/write-scope.ts', {
  exports: { ...write, addable: () => ({ ok: true, kind: 'code', path: tree.source }) }
});
const watch = await import('../src/lib/server/live/pull-watch.ts');
mock.module('../src/lib/server/live/pull-watch.ts', {
  exports: { ...watch, githubLedger: async (_: number, fn: () => Promise<unknown>) => fn() }
});
const { listTickets, reviewedTicket, materialize, linearTickets } =
  await import('../src/lib/server/workflows/sources.ts');

test('folder picker separates issues from trusted pulls and binds approval to project, title, origin and head', async () => {
  const mem = await (await import('@uuli/memory')).memory();
  await mem.db.exec("insert into chat_folders(id,name) values('orchard','Orchard')");
  await mem.setSetting('folder-defaults:orchard', { project: request.project });
  const access = {
    liveReads: true,
    liveWrites: true,
    agent: { cli: 'codex' },
    aiReadsText: true,
    folders: [],
    sources: {}
  };
  await mem.setSetting('access', access);
  const { waveCommits } = await import('../src/lib/server/workflows/sources.ts');
  const merge = { repo, sha, account: 'orchard-user' };
  assert.deepEqual(await waveCommits(request, [merge], async () => true), [sha]);
  await assert.rejects(waveCommits(request, [merge], async () => false));
  for (const change of [
    { repo: 'other/fruit' },
    { account: 'someone-else' },
    { sha: 'b'.repeat(40) }
  ])
    await assert.rejects(waveCommits(request, [{ ...merge, ...change }], async () => true));
  const issues = await listTickets({ ...request, kind: 'issues' });
  assert.deepEqual(
    issues.map((i) => i.title),
    [issue.html_url + ' Keep cool']
  );
  const pulls = await listTickets(request);
  assert.equal(pulls.length, 1);
  const [{ title, selection }] = pulls;
  assert.equal(selection.sha, sha);
  assert.equal((await reviewedTicket(request, title, selection))?.number, 7);
  await assert.rejects(reviewedTicket(request, title, { ...selection, number: 8 }));
  await assert.rejects(reviewedTicket(request, title + '!', selection));
  await assert.rejects(reviewedTicket(request, title, { ...selection, sha: 'c'.repeat(40) }));
  const { launchBatch, sourceFor } = await import('../src/lib/server/workflows/library.ts');
  assert.equal(sourceFor(issues[0].title, 'fixture').kind, 'github_issue');
  const { starterAgents } = await import('../src/lib/server/workflows/builtins.ts');
  const agents = starterAgents(
    [
      { cli: 'codex', profileId: 'a', mode: 'plan' },
      { cli: 'claude', profileId: 'b', mode: 'plan' }
    ],
    '2026-01-01'
  );
  const starts = await recordPresets();
  const launch = {
    envelope: scopeFor(request.project),
    ...request,
    workflowId: 'builtin-pr-review',
    agents: agents.map((a) => ({ id: a.id, profile: a.target.profileId })),
    items: [{ title, selection, start: 0 }]
  };
  await assert.rejects(
    launchBatch({ ...launch, items: [{ title, selection, start: 0, base: 'main' }] }, agents)
  );
  await launchBatch(launch, agents);
  assert.equal(fetches, 1);
  assert.equal(starts.length, 1);
  const runs = await mem.db.query(
    "select source_ref->>'kind' as kind,stages->0->'envelope'->'project'->>'baseBranch' as target from workflow_runs"
  );
  assert.deepEqual(runs.rows, [{ kind: 'github_pr', target: sha }]);
  assert.equal((await mem.db.query('select * from workflow_tasks')).rows.length, 0);
  origin = 'orchard/other';
  await assert.rejects(reviewedTicket(request, title, selection));
  origin = repo;
  await assert.rejects(listTickets({ ...request, project: '~/Other' }));
  await mem.setSetting('access', { ...access, liveReads: false });
  await assert.rejects(listTickets(request));
  assert.equal(reads, 2);
});

test('fetch only the verified PR into a pristine tree and recheck shared or resumed heads', async () => {
  const pin = { repo, number: 7, sha, projectId: 'fixture' };
  let head = tree.initial,
    fetched = 0,
    checked = 0;
  const git = {
    origin: async () => repo,
    verifiedPull: async () => true,
    previewHead: async () => head,
    pristine: async () => true,
    fetchPull: async (common: string, r: string, n: number) => {
      assert.deepEqual([common, r, n], [tree.common, repo, 7]);
      fetched++;
      return sha;
    },
    checkoutFetched: async (_: unknown, s: string) => {
      checked++;
      head = s;
      return true;
    }
  };
  const yes = async () => true;
  await assert.rejects(materialize(pin, tree, async () => false, git));
  await assert.rejects(
    materialize(pin, tree, yes, { ...git, origin: async () => 'elsewhere/fruit' })
  );
  await assert.rejects(materialize(pin, tree, yes, { ...git, verifiedPull: async () => false }));
  await assert.rejects(materialize(pin, tree, yes, { ...git, pristine: async () => false }));
  assert.equal(fetched, 0);
  await assert.rejects(
    materialize(pin, tree, yes, { ...git, fetchPull: async () => 'c'.repeat(40) })
  );
  assert.equal(checked, 0);
  await materialize(pin, tree, yes, git);
  await materialize(pin, tree, yes, git);
  assert.deepEqual([head, fetched, checked], [sha, 1, 1]);
});

test('the Linear picker uses one fixed read and never starts a model turn', async () => {
  const { codexApp } = await import('../src/lib/server/ai/codex-app.ts');
  const stdin = new PassThrough(),
    stdout = new PassThrough();
  const methods: string[] = [];
  const data = {
    issues: [
      {
        identifier: 'FR-3',
        title: 'Sort fruit',
        description: 'By size',
        url: 'https://linear.app/fruit/issue/FR-3/sort'
      },
      { identifier: 'FR-4', title: 'Wrong host', url: 'https://other.example/fruit/issue/FR-4' }
    ]
  };
  stdin.on('data', (chunk) => {
    const { id, method, params } = JSON.parse(String(chunk));
    methods.push(method);
    if (id === undefined) return;
    if (id === 3)
      assert.deepEqual(params, {
        threadId: 'fixture',
        server: 'linear',
        tool: 'list_issues',
        arguments: { limit: 50 }
      });
    const result = [
      {},
      {
        config: {
          features: { tool_call_mcp_elicitation: true },
          apps: { _default: { default_tools_approval_mode: 'prompt' } }
        }
      },
      {
        thread: { id: 'fixture', ephemeral: true },
        approvalPolicy: 'on-request',
        approvalsReviewer: 'user',
        sandbox: { type: 'readOnly', networkAccess: false }
      },
      { content: [{ text: JSON.stringify(data) }] }
    ][id];
    stdout.write(JSON.stringify({ id, result }) + '\n');
  });
  let response: unknown;
  const driver = codexApp({
    cwd: '/fixture',
    system: '',
    prompt: '',
    images: [],
    schema: null,
    servers: { linear: { url: 'https://mcp.linear.app/mcp' } },
    linearList: { server: 'linear', receive: (value) => (response = value) }
  });
  assert.ok(
    await driver({
      start: () =>
        ({
          stdin,
          stdout
        }) as unknown as import('node:child_process').ChildProcessWithoutNullStreams,
      signal: AbortSignal.timeout(3000),
      env: {},
      executable: 'fixture',
      emit: () => {}
    })
  );
  assert.deepEqual(methods, [
    'initialize',
    'initialized',
    'config/read',
    'thread/start',
    'mcpServer/tool/call'
  ]);
  assert.deepEqual(linearTickets(response), [
    { title: 'https://linear.app/fruit/issue/FR-3 Sort fruit\nBy size' }
  ]);
});

test('wave bases require all confirmed merges and never discard newer local commits', async () => {
  const [old, first, last, ahead] = ['1', '2', '3', '4'].map((s) => s.repeat(40));
  const includes = async (tip: string, ancestor: string) => tip > ancestor;
  assert.equal(await work.waveBase(old, [last, first], includes), last);
  assert.equal(await work.waveBase(ahead, [first, last], includes), ahead);
  assert.equal(await work.waveBase(old, [first, last], async () => false), undefined);
  assert.equal(await work.waveBase(old, ['main'], includes), undefined);
});
