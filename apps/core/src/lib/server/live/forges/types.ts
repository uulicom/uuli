import type { Forge } from '../../../chats/forge.ts';
import type { PullStatus } from '../../../chats/pull-status.ts';
import type { PullView } from '../pull-policy.ts';

export interface Thread {
  id: string;
  path: string;
  body: string;
}
export interface ForgeAdapter {
  kind: Forge;
  detect(remote: string): boolean;
  authStatus(): Promise<string>;
  destination(): Promise<string>;
  tip(base: string): Promise<string>;
  compareBase(base: string, parent: string): Promise<boolean>;
  createReview(branch: string, base: string, sha: string, title: string): Promise<number>;
  updateReview(common: string, sha: string, branch: string, expected?: string): Promise<void>;
  getChecks(job: PullStatus): Promise<PullView>;
  listReviewThreads(job: PullStatus): Promise<Thread[]>;
  failureLog(job: PullStatus): Promise<string>;
  merge(job: PullStatus): Promise<{ sha?: string } | null>;
}
export type Operations = Omit<ForgeAdapter, 'kind' | 'detect' | 'updateReview'>;
export function summary(state: string) {
  return {
    conclusion: [
      'failed',
      'failure',
      'rejected',
      'error',
      'broken',
      'canceled',
      'cancelled'
    ].includes(state)
      ? 'FAILURE'
      : ['success', 'approved', 'succeeded'].includes(state)
        ? 'SUCCESS'
        : 'PENDING'
  };
}
export function requireMatch(match: unknown): asserts match {
  if (!match) throw Error('The review changed. Check the project and branch.');
}
