export const pullSteps = {
  create: 'Create PR',
  checks: 'Monitor checks',
  merge: 'Merge when green',
  ci: 'Monitor merge CI'
} as const;
export type PullStep = keyof typeof pullSteps;
export function isPullStep(value: unknown): value is PullStep {
  return typeof value === 'string' && Object.hasOwn(pullSteps, value);
}
export const merges = (step: PullStep) => step === 'merge' || step === 'ci';

export const pullLabels = {
  created: 'PR open',
  monitoring: 'Merged · watching CI',
  awaitingDraft: 'Merged · CI skipped or cancelled. Checking later drafts',
  ciPassed: 'Merged · push workflows passed',
  ciFailed: 'Merged · CI failed',
  ciUnknown: 'Merged · CI unconfirmed',
  ciStopped: 'Merged · monitoring stopped',
  ciSkipped: 'Merged · CI cancelled or skipped',
  noCI: 'Merged · no push workflows found',
  draftReady: 'Merged · included in draft build',
  noDraft: 'Merged · draft unconfirmed',
  waiting: 'Waiting for checks',
  confirming: 'Verifying green checks',
  green: 'Checks passed',
  failed: 'Checks failed',
  review: 'Review or conflict needs attention',
  changed: 'Branch or base changed',
  paused: 'Watch paused. Check GitHub access',
  stopped: 'Watch stopped',
  closed: 'Closed',
  merged: 'Merged',
  uncertain: 'Verify the merge on GitHub'
} as const;
export type PullState = keyof typeof pullLabels;
export type PullStatus = {
  number: number;
  repo: string;
  sha: string;
  base: string;
  branch: string;
  merge: boolean;
  step?: PullStep;
  mergeSha?: string;
  runId?: number;
  repairBlocked?: boolean;
  suspendedSha?: string;
  repairMessage?: string;
  retryAt?: number;
  failedCount?: number;
  threadCount?: number;
  draftId?: number;
  state: PullState;
  until: number;
};
export const settledPull = (state: PullState) =>
  state === 'merged' ||
  state === 'ciPassed' ||
  state === 'draftReady' ||
  state === 'noCI' ||
  state === 'ciSkipped' ||
  state === 'ciStopped' ||
  state === 'closed';
export const watching = (state: PullState) =>
  state === 'waiting' ||
  state === 'confirming' ||
  state === 'monitoring' ||
  state === 'awaitingDraft';
export const suspendedWatch = (job: PullStatus) =>
  job.state === 'failed' && job.suspendedSha === job.sha;
export function pullProgress(job: PullStatus) {
  const wantsMerge = job.step === 'merge' || job.step === 'ci';
  if (job.state === 'uncertain')
    return 'Check the merge result before dismissing. No automatic retry.';
  if (job.state === 'paused') return 'Restore access and review this revision again.';
  if (job.state === 'review' || job.state === 'changed')
    return 'Resolve the review or branch change and approve the current revision.';
  if (job.state === 'monitoring' || job.state === 'awaitingDraft')
    return 'Following push workflows for ' + job.mergeSha?.slice(0, 8) + '.';
  if (
    job.state === 'failed' ||
    job.state === 'waiting' ||
    job.state === 'confirming' ||
    job.state === 'green'
  ) {
    if (job.until <= Date.now()) return 'Watch expired. Review again to resume.';
    if (job.retryAt && job.retryAt > Date.now()) return 'Could not read status. Retrying shortly.';
    if (job.suspendedSha === job.sha && wantsMerge)
      return (
        'Merge suspended until checks pass on ' +
        job.sha.slice(0, 8) +
        (job.step === 'ci' ? '. Then follow CI.' : '.')
      );
    if (job.merge && job.state !== 'failed')
      return job.step === 'ci' ? 'Merge when green and follow CI.' : 'Merge when green.';
    if (wantsMerge) return 'Merge needs fresh approval.';
    return job.state === 'green' ? 'Checks complete.' : 'Watch only.';
  }
  if (job.state === 'created') return 'PR only.';
  if (
    job.state === 'ciFailed' ||
    job.state === 'ciUnknown' ||
    job.state === 'ciSkipped' ||
    job.state === 'noDraft'
  )
    return 'Check the push workflow on the code host.';
  if (job.state === 'stopped' || job.state === 'ciStopped') return 'No further actions.';
  return 'Complete.';
}
export type ReviewExcerpt = { id: string; title: string; body: string };
export type ReviewPick = {
  number: number;
  sha: string;
  kind: 'checks' | 'comments';
  ids: string[];
};
