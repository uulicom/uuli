import { permitAsks } from '../ai/permits.ts';
import { changedFiles } from '../live/checkpoint-diff.ts';
import { capture, requireState, type Shot, type Space } from '../live/checkpoint-space.ts';
import { checkout, proposedRange } from '../live/commit.ts';
import { proposalFor } from '../live/proposal.ts';
import { reviewCard } from './reviews.ts';

// Resolve only a pending tool request, never a list of paths or revisions
// supplied by a phone. A branch comparison in Changes includes local edits,
// so it cannot stand in for the committed PR range.
export async function proposalSnapshot(c: Space, approvalId: string) {
  const ask = permitAsks().find(
    (a) => a.chat === c.chat && reviewCard(a)?.approvalId === approvalId
  );
  requireState(ask);
  const { remoteHost } = await import('../hosts/ssh-transport.ts');
  requireState(!(await remoteHost(c.chat)));
  const proposal = proposalFor(ask);
  requireState(proposal && c.git && c.active && c.current() && c.folder === proposal.folder);
  const { parent, branch } = await checkout(c.folder);
  requireState(parent && (await c.git.revision('HEAD')) === parent);
  const pull = proposal.kind === 'pull';
  const range = pull ? await proposedRange(c.folder, parent, proposal.target) : undefined;
  requireState(
    !pull ||
      (range && range.target !== branch && proposal.head === parent && (await proposal.current()))
  );
  const selected = pull ? undefined : new Set(proposal.files);
  if (!pull) requireState(proposal.files.every(c.allowed) && proposal.stillCurrent(branch, parent));

  // Read both complete PR trees so that a protected or unsupported changed
  // file invalidates the whole review instead of silently disappearing.
  const git = c.git;
  const shot = async (tree: string): Promise<Shot> => ({ tree, entries: await git.read(tree) });
  const before = await shot(range?.from ?? parent);
  const after = pull
    ? await shot(parent)
    : await capture({ ...c, allowed: (path) => !!selected?.has(path) && c.allowed(path) });
  if (selected) {
    for (const snapshot of [before, after])
      for (const name of snapshot.entries.keys())
        if (!selected.has(name)) snapshot.entries.delete(name);
  }
  const paths = changedFiles(before, after);
  requireState(
    paths.length &&
      paths.every((name) => c.permitted(name) && c.allowed(name)) &&
      (!selected || paths.length === selected.size)
  );
  const current = () =>
    c.current() &&
    permitAsks().includes(ask) &&
    reviewCard(ask)?.approvalId === approvalId &&
    (pull || proposal.stillCurrent(branch, parent));
  requireState(current());
  return {
    current,
    before,
    after,
    paths,
    base: range?.target ?? null,
    kind: proposal.kind,
    binding: [
      approvalId,
      proposal.kind,
      branch,
      parent,
      range,
      paths.map((p) => [p, before.entries.get(p), after.entries.get(p)])
    ],
    authorize: () => {
      if (pull) proposal.approved = range;
    }
  };
}
