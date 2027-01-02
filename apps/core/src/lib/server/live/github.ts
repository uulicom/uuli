import { detect, kindOf, projectURL, reviewURL } from '../../chats/forge.ts';
import { githubEnv, validLogin } from './github-profile.ts';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { forgeEnvironment, forgeProgram, os, run, type ForgeTool } from '@uuli/platform';
import {
  completeDraft,
  installer,
  githubRepo,
  matchesReview,
  type PullView
} from './pull-policy.ts';
import type { PullStatus } from '../../chats/pull-status.ts';

function program(tool: ForgeTool) {
  const target = forgeProgram(tool);
  if (!target) throw new Error('Code host CLI unavailable');
  return target;
}

// Git always passes its credential helper to sh, including on Windows.
// Only fixed program paths and fixed flags are ever part of that command.
function helper(tool: Exclude<ForgeTool, 'git'>) {
  const { file, prefix } = program(tool);
  const executable = [file.replaceAll('\\', '/'), ...prefix].map((s) => "'" + s + "'").join(' ');
  if (tool !== 'az') return 'credential.helper=!' + executable + ' auth git-credential';
  return (
    'credential.helper=!f() { test "$1" = get || exit 0; t=$(' +
    executable +
    ' account get-access-token --resource 499b84ac-1321-427f-aa17-267ca6975798 --query accessToken --output tsv --only-show-errors) || exit 1; test -n "$t" || exit 1; printf "username=AzureDevOps\\npassword=%s\\n" "$t"; }; f'
  );
}

async function output(tool: ForgeTool, args: string[], extra: NodeJS.ProcessEnv = {}) {
  const { file, prefix } = program(tool);
  const { cwd, env } = forgeEnvironment();
  const r = await run(file, [...prefix, ...args], {
    cwd,
    env: {
      ...env,
      ...githubEnv(),
      GH_HOST: 'github.com',
      GH_PROMPT_DISABLED: '1',
      GIT_TERMINAL_PROMPT: '0',
      GCM_INTERACTIVE: 'never',
      GH_NO_UPDATE_NOTIFIER: '1',
      GIT_CONFIG_GLOBAL: os === 'win32' ? 'NUL' : '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_ALLOW_PROTOCOL: 'https',
      AZURE_EXTENSION_USE_DYNAMIC_INSTALL: 'no',
      AZURE_CORE_COLLECT_TELEMETRY: 'false',
      GLAB_CHECK_UPDATE: 'false',
      ...extra
    },
    timeoutMs: 45000
  });
  if (!r.ok) throw new Error('Code host operation failed');
  return r.stdout.trim();
}
export const forgeOutput = (tool: 'gh' | 'glab' | 'az', args: string[]) => output(tool, args);
const api = async (path: string, ...args: string[]) =>
  JSON.parse(await output('gh', ['api', path, ...args]));
export const account = () => output('gh', ['api', 'user', '--jq', '.id']);
export async function origin(folder: string, allForges = false) {
  const parse = allForges ? detect : githubRepo;
  const git = (...args: string[]) =>
    output('git', [
      '-C',
      folder,
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'core.fsmonitor=false',
      ...args
    ]);
  const repo = parse(await git('remote', 'get-url', '--push', '--all', 'origin'));
  if (!repo || parse(await git('remote', 'get-url', '--all', 'origin')) !== repo)
    throw new Error('Unsupported origin');
  return repo;
}
// Verify the authenticated account, never the PR author's association or a public member list.
export async function organizationMember(repo: string) {
  const owner = repo.split('/')[0];
  if (!validLogin(owner) || githubRepo('https://github.com/' + repo) !== repo) return;
  const user = await signedInUser();
  const membership = await api(
    'user/memberships/orgs/' + owner,
    '--jq',
    '{state,org:.organization.login,id:.user.id}'
  );
  if (activeMembership(membership, owner, user.id)) return user.id;
}
export function activeMembership(
  membership: { state?: unknown; org?: unknown; id?: unknown } | null,
  owner: string,
  userId: string
) {
  return (
    membership?.state === 'active' &&
    typeof membership.org === 'string' &&
    membership.org.toLowerCase() === owner.toLowerCase() &&
    Number.isSafeInteger(membership.id) &&
    String(membership.id) === userId
  );
}

// A fork, missing metadata or a different revision always needs a fresh decision.
export function trustedPull(
  data: { head?: { sha?: string; repo?: { full_name?: string } }; author_association?: string },
  repo: string,
  sha: string
) {
  return (
    data.head?.sha === sha &&
    data.head?.repo?.full_name?.toLowerCase() === repo.toLowerCase() &&
    ['OWNER', 'MEMBER', 'COLLABORATOR'].includes(data.author_association ?? '')
  );
}
export async function verifiedPull(repo: string, number: number, sha: string) {
  if (
    !Number.isSafeInteger(number) ||
    number < 1 ||
    githubRepo('https://github.com/' + repo) !== repo
  )
    return false;
  const result = await output('gh', [
    'api',
    'repos/' + repo + '/pulls/' + number,
    '--jq',
    '{author_association, head: {sha: .head.sha, repo: {full_name: .head.repo.full_name}}}'
  ]);
  return trustedPull(JSON.parse(result), repo, sha);
}
export async function openTickets(repo: string, pulls: boolean): Promise<unknown> {
  if (githubRepo('https://github.com/' + repo) !== repo) throw Error();
  const endpoint = pulls ? 'pulls' : 'issues';
  return api(
    'repos/' + repo + '/' + endpoint + '?state=open&per_page=100',
    '--jq',
    pulls
      ? '[.[] | {number,title,body,html_url,author_association,head:{sha:.head.sha,repo:{full_name:.head.repo.full_name}}}]'
      : '[.[] | select(.pull_request == null) | {number,title,body,html_url}]'
  );
}
export async function destination(repo: string) {
  const info = await api('repos/' + repo);
  if (
    info.full_name?.toLowerCase() !== repo.toLowerCase() ||
    !info.permissions?.push ||
    info.archived ||
    !/^[\w][\w./-]*$/.test(info.default_branch)
  )
    throw new Error('Unavailable repository');
  return String(info.default_branch);
}
// Derive the destination from GitHub. A tool call can only supply the PR number.
export function updateBranch(
  data: {
    number?: number;
    state?: string;
    head?: { ref?: string; sha?: string; repo?: { full_name?: string } };
    base?: { ref?: string; repo?: { full_name?: string } };
  },
  repo: string,
  number: number,
  defaultBranch: string
) {
  const branch = data.head?.ref;
  if (
    data.state !== 'open' ||
    data.number !== number ||
    data.head?.repo?.full_name?.toLowerCase() !== repo.toLowerCase() ||
    data.base?.repo?.full_name?.toLowerCase() !== repo.toLowerCase() ||
    !data.head?.sha ||
    !/^[0-9a-f]{40}$/.test(data.head.sha) ||
    !branch ||
    branch === defaultBranch ||
    !data.base.ref ||
    branch === data.base.ref ||
    !/^[\w][\w./-]*$/.test(branch) ||
    branch.includes('..') ||
    branch.includes('//') ||
    branch.split('/').some((p) => p.startsWith('.') || p.endsWith('.lock')) ||
    /[./]$/.test(branch)
  )
    return;
  return { branch, sha: data.head.sha };
}

export async function updateTarget(repo: string, number: number) {
  const base = await destination(repo);
  const data = await api('repos/' + repo + '/pulls/' + number);
  const branch = updateBranch(data, repo, number, base);
  if (!branch) return;
  return { ...branch, baseRef: String(data.base.ref), baseSha: String(data.base.sha) };
}

export async function signedInUser() {
  const user = await api('user', '--jq', '{id,login}');
  if (
    !Number.isSafeInteger(user.id) ||
    typeof user.login !== 'string' ||
    !/^[\w-]+$/.test(user.login)
  )
    throw new Error('Could not verify the GitHub account');
  return { id: String(user.id), login: user.login as string };
}

export async function compareBase(repo: string, base: string, parent: string) {
  const info = await api(
    'repos/' + repo + '/compare/' + parent + '...' + encodeURIComponent(base) + '?per_page=1'
  );
  return info.status === 'identical' || info.status === 'ahead';
}

// The temporary repository has no project hooks, URL rewrites or credential helpers.
// The server's advertised ref must still match the reviewed PR. A normal push
// alone could recreate a deleted branch. Only this disposable hook runs.
export const checkUpdate = `#!/bin/sh
read -r source sha target old || exit 1
test "$target" = "$UULI_REVIEWED_REF" && test "$old" = "$UULI_REVIEWED_HEAD" || exit 1
if read -r extra; then exit 1; fi
exit 0
`;

export async function push(
  common: string,
  repo: string,
  sha: string,
  branch: string,
  expected?: string
) {
  const kind = kindOf(repo);
  if (detect(projectURL(repo)) !== repo || !/^[0-9a-f]{40}$/.test(sha))
    throw Error('Unverified destination');
  const dir = await mkdtemp(join(tmpdir(), 'uuli-publish-'));
  try {
    await output('git', ['init', '--bare', '--template=', dir]);
    if (expected) await writeFile(join(dir, 'pre-push'), checkUpdate, { flag: 'wx', mode: 0o700 });
    await output(
      'git',
      [
        '--git-dir=' + dir,
        '-c',
        'core.hooksPath=' + (expected ? dir : '/dev/null'),
        '-c',
        helper(kind === 'ado' ? 'az' : kind === 'gitlab' ? 'glab' : 'gh'),
        '-c',
        'credential.useHttpPath=true',
        '-c',
        'http.followRedirects=false',
        'push',
        '--no-follow-tags',
        '--no-recurse-submodules',
        projectURL(repo) + (kind === 'ado' ? '' : '.git'),
        sha + ':refs/heads/' + branch
      ],
      {
        GIT_ALTERNATE_OBJECT_DIRECTORIES: join(common, 'objects'),
        ...(expected
          ? { UULI_REVIEWED_REF: 'refs/heads/' + branch, UULI_REVIEWED_HEAD: expected }
          : {})
      }
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function openPull(
  repo: string,
  branch: string,
  base: string,
  sha: string,
  title: string
) {
  const path = 'repos/' + repo + '/pulls';
  const existing = await api(
    path + '?state=open&head=' + encodeURIComponent(repo.split('/')[0] + ':' + branch)
  );
  if (existing.length > 1) throw new Error('Multiple pull requests');
  const pr =
    existing[0] ??
    (await api(
      path,
      '-X',
      'POST',
      '-f',
      'head=' + branch,
      '-f',
      'base=' + base,
      '-f',
      'title=' + title,
      '-f',
      'body=Changes from the reviewed worktree commit ' + sha + '.'
    ));
  if (
    pr.head.sha !== sha ||
    pr.head.ref !== branch ||
    pr.head.repo.full_name !== pr.base.repo.full_name ||
    pr.base.ref !== base ||
    !Number.isSafeInteger(pr.number)
  )
    throw new Error('Pull request changed');
  return Number(pr.number);
}
export async function viewPull(job: PullStatus): Promise<PullView> {
  const view = JSON.parse(
    await output('gh', [
      'pr',
      'view',
      String(job.number),
      '-R',
      job.repo,
      '--json',
      'url,number,headRefName,headRefOid,baseRefName,mergeCommit,state,isCrossRepository,isDraft,mergeStateStatus,reviewDecision,statusCheckRollup'
    ])
  );
  // GitHub can redirect an old repository name to a different destination.
  if (view.url?.toLowerCase() !== reviewURL(job.repo, job.number).toLowerCase())
    throw new Error('Pull request destination changed');
  return view;
}
export async function mergePull(job: PullStatus) {
  const r = await api(
    'repos/' + job.repo + '/pulls/' + job.number + '/merge',
    '-X',
    'PUT',
    '-f',
    'sha=' + job.sha,
    '-f',
    'merge_method=merge'
  );
  if (r.merged !== true) return null;
  const view = await viewPull(job);
  const sha = view.mergeCommit?.oid;
  if (
    !matchesReview(job, view) ||
    view.state !== 'MERGED' ||
    !sha ||
    !/^[a-f0-9]{40}$/.test(sha) ||
    sha !== r.sha
  )
    throw new Error('Merge result unconfirmed');
  return { sha };
}

export async function pushRuns(job: PullStatus) {
  if (!job.mergeSha || !/^[a-f0-9]{40}$/.test(job.mergeSha))
    throw new Error('Missing merge commit');
  return api(
    'repos/' +
      job.repo +
      '/actions/runs?event=push&per_page=100&branch=' +
      encodeURIComponent(job.base) +
      '&head_sha=' +
      job.mergeSha,
    '--jq',
    '{total_count,workflow_runs:[.workflow_runs[] | {id,path,head_sha,head_branch,event,status,conclusion}]}'
  );
}

export async function includedDraft(job: PullStatus): Promise<number | undefined> {
  if (!installer(job) || !job.mergeSha || !/^[a-f0-9]{40}$/.test(job.mergeSha)) return;
  const drafts = await api(
    'repos/' + job.repo + '/releases?per_page=30',
    '--jq',
    '[.[]|select(.draft)|{id,draft,tag_name,target_commitish,assets:[.assets[]|{state,name,size}]}]'
  );
  for (const draft of drafts.filter(completeDraft).slice(0, 3)) {
    if (
      Number.isSafeInteger(draft.id) &&
      (draft.target_commitish === job.mergeSha ||
        (await compareBase(job.repo, draft.target_commitish, job.mergeSha)))
    )
      return draft.id;
  }
}

// Fetch through a disposable bare repository. The project supplies neither credentials nor
// URL rewrites. Only objects enter the shared store. No project refs or FETCH_HEAD change.
export async function fetchPull(common: string, repo: string, number: number) {
  if (
    githubRepo('https://github.com/' + repo) !== repo ||
    !Number.isSafeInteger(number) ||
    number < 1
  )
    throw new Error('Invalid PR');
  return fetchObject(common, repo, 'refs/pull/' + number + '/head');
}

// Fetch only a verified commit. Neither a moving branch nor a PR ref selects the object.
export async function fetchCommit(common: string, repo: string, sha: string) {
  if (githubRepo('https://github.com/' + repo) !== repo || !/^[a-f0-9]{40}$/.test(sha))
    throw Error('Invalid commit');
  return fetchObject(common, repo, sha);
}
export const fetchMerge = fetchCommit;

async function fetchObject(common: string, repo: string, ref: string) {
  const dir = await mkdtemp(join(tmpdir(), 'uuli-fetch-'));
  try {
    await output('git', ['init', '--bare', '--template=', dir]);
    const git = ['--git-dir=' + dir, '-c', 'core.hooksPath=/dev/null'];
    const objects = { GIT_OBJECT_DIRECTORY: join(common, 'objects') };
    await output(
      'git',
      [
        ...git,
        '-c',
        helper('gh'),
        'fetch',
        '--no-auto-maintenance',
        '--no-tags',
        '--no-recurse-submodules',
        'https://github.com/' + repo + '.git',
        ref
      ],
      objects
    );
    return await output('git', [...git, 'rev-parse', '--verify', 'FETCH_HEAD^{commit}'], objects);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// Only project login metadata leaves gh. Never request token fields.
export async function logins() {
  const rows: unknown = JSON.parse(
    await output('gh', [
      'auth',
      'status',
      '--hostname',
      'github.com',
      '--json',
      'hosts',
      '--jq',
      '[.hosts["github.com"][] | select(.state=="success") | {login,active}]'
    ])
  );
  if (!Array.isArray(rows)) throw new Error('GitHub CLI login list unavailable');
  return rows.flatMap((row) =>
    validLogin(row?.login) ? [{ login: row.login as string, active: row.active === true }] : []
  );
}
