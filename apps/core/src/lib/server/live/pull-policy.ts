import type { PullState, PullStatus } from '../../chats/pull-status.ts';

export function githubRepo(url: string) {
  const m =
    /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(
      url
    );
  if (!m || m[1].split('/').some((s) => s.startsWith('.') || s.endsWith('.'))) return;
  return m[1];
}

// Only direct, single-purpose requests can skip the confirmation in Auto.
export function directRequest(text: string, merge: boolean) {
  const words = text.trim().replace(/\s+/g, ' ').replace(/[.!]$/, '');
  const m =
    /^(?:please |go ahead and )?(?:(?:commit(?: the)?(?: changes)? and )?(?:open|create|cut|make)(?: me)? (?:a |the )?|put (?:this|it|the (?:[\w-]+ ){0,6}(?:fix|changes)) (?:in|into) a )(?:pr|pull request)(?:,? (?:and )?(?:then )?(merge)(?: it| the (?:pr|pull request))? (?:once|when|after|if) (?:it (?:goes|is) |it's |(?:all )?(?:the )?(?:ci |required )?checks (?:are )?|ci (?:is )?)?(?:green|pass|passes|succeeds))?$/i.exec(
      words
    );
  return !!m && !!m[1] === merge;
}

export type PullView = {
  number: number;
  headRefName: string;
  headRefOid: string;
  mergeCommit?: { oid: string } | null;
  baseRefName: string;
  state: string;
  isCrossRepository: boolean;
  isDraft: boolean;
  mergeStateStatus: string;
  reviewDecision: string;
  statusCheckRollup: {
    name?: string;
    context?: string;
    workflowName?: string;
    conclusion?: string;
    state?: string;
    status?: string;
  }[];
};
export function matchesReview(job: PullStatus, view: PullView) {
  return (
    view.number === job.number &&
    view.headRefName === job.branch &&
    view.baseRefName === job.base &&
    view.headRefOid === job.sha &&
    view.isCrossRepository === false
  );
}
const failedResults = new Set([
  'FAILURE',
  'ERROR',
  'TIMED_OUT',
  'CANCELLED',
  'ACTION_REQUIRED',
  'STARTUP_FAILURE',
  'STALE'
]);
// A blocked review can also have failed checks. Count them independently of merge readiness.
export function failedChecks(view: PullView) {
  return view.statusCheckRollup.filter((c) => failedResults.has(c.conclusion || c.state || ''))
    .length;
}
export function nextState(job: PullStatus, view: PullView): PullState | 'merge' {
  if (!matchesReview(job, view)) return 'changed';
  if (view.state === 'MERGED') return 'merged';
  if (view.state !== 'OPEN') return 'closed';
  if (
    view.isDraft ||
    view.reviewDecision === 'CHANGES_REQUESTED' ||
    view.mergeStateStatus === 'DIRTY'
  )
    return 'review';
  const checks = view.statusCheckRollup;
  const results = checks.map((c) => c.conclusion || c.state || '');
  if (failedChecks(view)) return 'failed';
  if (
    !checks.length ||
    (job.repo.toLowerCase() === 'uulicom/uuli' &&
      !checks.some(
        (c) => c.name === 'check' && c.conclusion === 'SUCCESS' && c.workflowName === 'Check'
      )) ||
    !results.every((s) => s === 'SUCCESS') ||
    checks.some((c) => c.status && c.status !== 'COMPLETED')
  )
    return 'waiting';
  if (!job.merge || job.step === 'checks' || job.step === 'create') return 'green';
  if (view.mergeStateStatus === 'UNKNOWN') return 'waiting';
  if (view.reviewDecision === 'REVIEW_REQUIRED' || view.mergeStateStatus !== 'CLEAN')
    return 'review';
  return job.state === 'confirming' ? 'merge' : 'confirming';
}

export type PushRun = {
  id: number;
  path: string;
  head_sha: string;
  head_branch: string;
  event: string;
  status: string;
  conclusion: string | null;
};
export function installer(job: Pick<PullStatus, 'repo' | 'base'>) {
  return job.repo.toLowerCase() === 'uulicom/uuli' && job.base === 'main';
}
export function pushResult(
  job: PullStatus,
  response: { total_count: number; workflow_runs: PushRun[] },
  elapsed: number
) {
  const runs = response.workflow_runs;
  if (
    !Array.isArray(runs) ||
    response.total_count !== runs.length ||
    !job.mergeSha ||
    runs.some(
      (r) =>
        r.head_sha !== job.mergeSha ||
        r.head_branch !== job.base ||
        r.event !== 'push' ||
        !Number.isSafeInteger(r.id)
    )
  )
    return { state: 'ciUnknown' } as const;
  if (!runs.length) return { state: elapsed < 600000 ? 'monitoring' : 'noCI' } as const;
  const failed = runs.find((r) =>
    ['failure', 'timed_out', 'action_required', 'startup_failure'].includes(r.conclusion ?? '')
  );
  if (failed) return { state: 'ciFailed', runId: failed.id } as const;
  const pending = runs.find((r) => r.status !== 'completed');
  if (pending || elapsed < 60000)
    return { state: 'monitoring', runId: (pending ?? runs[0]).id } as const;
  const skipped = runs.find((r) => r.conclusion !== 'success');
  if (skipped) return { state: 'ciSkipped', runId: skipped.id } as const;
  const draft = runs.find((r) => r.path === '.github/workflows/mac-draft.yml');
  return { state: installer(job) ? 'noDraft' : 'ciPassed', runId: (draft ?? runs[0]).id } as const;
}

// This project's installer can replace an existing draft with a newer main build.
export function completeDraft(r: {
  draft: boolean;
  tag_name: string;
  target_commitish: string;
  assets: { state: string; name: string; size: number }[];
}) {
  if (
    !r.draft ||
    !/^v\d+\.\d+\.\d+$/.test(r.tag_name) ||
    !/^[a-f0-9]{40}$/.test(r.target_commitish)
  )
    return false;
  const names = new Set(
    r.assets.filter((a) => a.state === 'uploaded' && a.size > 0).map((a) => a.name)
  );
  const dmg = [...names].filter(
    (n) => n.startsWith('Uuli-' + r.tag_name.slice(1) + '-macOS-arm64-') && n.endsWith('.dmg')
  );
  if (dmg.length !== 1) return false;
  const stem = dmg[0].slice(0, -4);
  return (
    names.has('latest.json') &&
    [...names].some((n) => n.startsWith('SHA256SUMS-')) &&
    ['.models.json', '.app.tar.gz', '.app.tar.gz.sig'].every((ext) => names.has(stem + ext))
  );
}
