import { linkPull } from './resources.ts';
import type { LiveTurn } from './turn.ts';
import { said, actionResult } from './lines.ts';
import { checkoutFetched, pristine } from './worktree.ts';
import { approvePreview, previewAllowed } from './preview-approval.ts';
import { origin, fetchPull } from './github.ts';
import { githubCall } from './pull-watch.ts';
const busy = new Set<string>();
export async function checkoutPull(turn: LiveTurn, number?: number) {
  const tree = turn.write?.session?.worktree;
  const fresh = 'Use a fresh isolated worktree with commands enabled. Keep existing work intact.';
  if (!number || !Number.isSafeInteger(number) || number < 1)
    return said('Supply the GitHub PR number.');
  if (!tree || busy.has(tree.folder)) return said(fresh);
  busy.add(tree.folder);
  try {
    if (!(await previewAllowed(turn)) || !(await pristine(tree))) return said(fresh);
    const repo = await origin(tree.folder);
    const intent = turn.write?.previewIntent;
    const member =
      intent?.memberOnly &&
      !intent.declined &&
      !intent.used?.has('checkout-pr') &&
      intent.pr === number &&
      (!intent.repo || intent.repo === repo.toLowerCase()) &&
      (await previewAllowed(turn, 'checkout-pr'))
        ? await githubCall(turn.chat!, Buffer.byteLength(repo), async () =>
            (await import('./github.ts')).organizationMember(repo)
          ).catch(() => undefined)
        : undefined;
    const approved = await approvePreview(
      turn,
      { kind: 'checkout-pr', number, repo, member },
      'Check out PR #' + number + '?',
      'Fetch from GitHub into this clean worktree. Your original checkout stays as it is. Managed checkout clears saved checkout permissions. Only run code from authors you trust.',
      { Repository: repo, Branch: tree.branch }
    );
    if (!approved) return said('Checkout was not approved or access changed. Do not retry.');
    const allowed = async () =>
      (await previewAllowed(turn, approved === 'auto' ? 'checkout-pr' : undefined)) &&
      (await origin(tree.folder)) === repo;
    const sha = await githubCall(turn.chat!, Buffer.byteLength(repo + number), async () => {
      if (!(await allowed())) throw new Error('Access changed');
      if (
        approved === 'auto' &&
        member &&
        (await (await import('./github.ts')).account()) !== member
      )
        throw new Error('Account changed');
      return fetchPull(tree.common, repo, number);
    });
    let automatic = approved === 'auto';
    if (
      (turn.native || automatic) &&
      !(await githubCall(turn.chat!, Buffer.byteLength(repo + number), async () =>
        (await import('./github.ts')).verifiedPull(repo, number, sha)
      ).catch(() => false))
    ) {
      if (turn.native)
        return said(
          'Native tools cannot switch to this revision. Ask “Check out PR #' +
            number +
            '” in Auto to review it with managed tools.'
        );
      // The automatic fetch consumed the request. Review this exact commit separately.
      const reviewed = await approvePreview(
        turn,
        { kind: 'checkout-pr', number, repo },
        'Review checkout of PR #' + number + '?',
        'Uuli could not verify this revision as a trusted contribution. Check it out with managed tools and clear saved checkout access? Only run code you trust.',
        { Repository: repo, Branch: tree.branch, Commit: sha }
      );
      if (reviewed !== true || !(await allowed()))
        return said('Checkout was not approved or access changed. Do not retry.');
      automatic = false;
    }
    if (!(await checkoutFetched(tree, sha, allowed)))
      return said('Could not verify the checkout. Check Git status before continuing. ' + fresh);
    if (!turn.native) (await import('./session.ts')).clearCheckoutAccess(turn.write!.session!);
    if (automatic && turn.write?.previewIntent) {
      turn.write.previewIntent.checkedOut = number;
      turn.write.previewIntent.checkoutHead = sha;
    }
    const saved = await linkPull(turn.chat!, { repo, number, sha, kind: 'checkout' }).then(
      () => true,
      () => false
    );
    if (!saved)
      return actionResult(
        'Checked out PR #' +
          number +
          ' at ' +
          sha +
          '. Could not save the chat link. Do not repeat the checkout.',
        'changed'
      );
    turn.write!.macCommand!.decision(
      'Checked out PR #' + number + ' at ' + sha.slice(0, 10) + ' in the isolated worktree.'
    );
    return actionResult(
      'Checked out PR #' +
        number +
        ' at ' +
        sha +
        '. Inspect the new files and dependencies before running anything.',
      'changed'
    );
  } catch {
    return said(
      'Could not verify the GitHub origin or fetch that PR. Check its number, repository access and GitHub CLI login in Folder settings > CLI access. Do not switch accounts globally.'
    );
  } finally {
    busy.delete(tree.folder);
  }
}
