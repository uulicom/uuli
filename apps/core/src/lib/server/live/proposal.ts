import type { PermitAsk } from '../../permits/types.ts';
import type { proposedRange } from './commit.ts';

export type CommitProposal = {
  kind: 'commit';
  folder: string;
  files: string[];
  stillCurrent: (branch: string, head: string) => boolean;
};
export type PullProposal = {
  kind: 'pull';
  folder: string;
  head: string;
  target?: string;
  current: () => Promise<boolean>;
  approved?: Awaited<ReturnType<typeof proposedRange>>;
};
type Local = NonNullable<PermitAsk['local']>;

// Keep checkout paths and live guards off every serialized permit. Only the
// exact pending object created by the tool can grant access to this review.
const proposals = new WeakMap<Local, CommitProposal | PullProposal>();
export function bindProposal(local: Local, proposal: CommitProposal | PullProposal) {
  proposals.set(local, proposal);
  return local;
}
export function proposalFor(ask: PermitAsk) {
  return ask.local && proposals.get(ask.local);
}
