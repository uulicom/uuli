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
  failedCount?: number;
  threadCount?: number;
  draftId?: number;
  state: PullState;
  until: number;
};
export const watching = (state: PullState) =>
  state === 'waiting' ||
  state === 'confirming' ||
  state === 'monitoring' ||
  state === 'awaitingDraft';
export type ReviewExcerpt = { id: string; title: string; body: string };
export type ReviewPick = {
  number: number;
  sha: string;
  kind: 'checks' | 'comments';
  ids: string[];
};
