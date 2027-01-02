import { linkPull } from './resources.ts';
import { canSwitchTurn, rebindTurnSession, type LiveTurn } from './turn.ts';
import { said, actionResult } from './lines.ts';
import {
  checkoutFetched,
  pristine,
  switchWorktree,
  switchBlocker,
  blockedSwitch
} from './worktree.ts';
import { approvePreview, previewAllowed } from './preview-approval.ts';
import { origin, fetchPull } from './github.ts';
import { settledPull } from '../../chats/pull-status.ts';
import { record } from '../diagnostics.ts';
import { logApproval } from '../approval-history.ts';
import { githubCall, load } from './pull-watch.ts';
const busy = new Set<string>();
export async function checkoutPull(turn: LiveTurn, number?: number) {
  const session = turn.write?.session;
  const tree = session?.worktree;
  const fresh = 'Use a fresh isolated worktree with commands enabled. Keep existing work intact.';
  if (!number || !Number.isSafeInteger(number) || number < 1)
    return said('Supply the GitHub PR number.');
  if (!tree || busy.has(tree.folder)) return said(fresh);
  busy.add(tree.folder);
  try {
    if (!(await previewAllowed(turn)) || turn.afterReply) return said(fresh);
    const rotate = !(await pristine(tree));
    const { chat, id } = session;
    let forceReview = false;
    if (rotate) {
      if (!canSwitchTurn(turn))
        return said('Finish this turn before switching worktrees. Keep your current edits intact.');
      const reason = await switchBlocker(chat, tree, id, true);
      if (reason && reason !== 'unsaved_changes')
        return said(blockedSwitch('checkout-pr', reason).message);
      const watch = await load(chat);
      forceReview = !!turn.native || !!reason || !!(watch && !settledPull(watch.state));
    }
    const repo = await origin(tree.folder);
    const intent = turn.write?.previewIntent;
    const member =
      !forceReview &&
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
    const fields: Record<string, string> = rotate
      ? { Repository: repo, 'Current branch': tree.branch, Checkout: 'Fresh isolated worktree' }
      : { Repository: repo, Branch: tree.branch };
    const approved = await approvePreview(
      turn,
      { kind: 'checkout-pr', number, repo, member, forceReview },
      'Check out PR #' + number + (rotate ? ' in a new worktree?' : '?'),
      rotate
        ? 'Fetch from GitHub into a fresh worktree. Your current branch and edits stay untouched in ~/Uuli Worktrees. Saved checkout permissions are cleared. Only run code from authors you trust.'
        : 'Fetch from GitHub into this clean worktree. Your original checkout stays as it is. Managed checkout clears saved checkout permissions. Only run code from authors you trust.',
      fields
    );
    if (!approved) {
      if (rotate) record('chat.worktreeSwitch', { trigger: 'checkout-pr', outcome: 'declined' });
      return said('Checkout was not approved or access changed. Do not retry.');
    }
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
        { ...fields, Commit: sha }
      );
      if (reviewed !== true || !(await allowed()))
        return said('Checkout was not approved or access changed. Do not retry.');
      automatic = false;
    }
    const apply = async () => {
      let location = 'in the isolated worktree';
      if (rotate) {
        const result = await switchWorktree({
          chat,
          previous: tree,
          expectedSessionId: id,
          trigger: 'checkout-pr',
          setup: false,
          signal: turn.signal,
          requireClean: automatic,
          valid: () => canSwitchTurn(turn) && allowed(),
          prepareNewTree: (next) => checkoutFetched(next, sha, allowed)
        });
        if (!result.ok) return said(result.message);
        await rebindTurnSession(turn, result.session, result.access);
        await logApproval(chat, 'work-session', 'allowed', 'session', turn.agent);
        location =
          'in ' +
          result.session.shown +
          ' on ' +
          result.session.worktree!.branch +
          '. Kept ' +
          tree.branch +
          ' intact';
      } else {
        if (!(await checkoutFetched(tree, sha, allowed)))
          return said(
            'Could not verify the checkout. Check Git status before continuing. ' + fresh
          );
        if (!turn.native) (await import('./session.ts')).clearCheckoutAccess(turn.write!.session!);
      }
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
        'Checked out PR #' + number + ' at ' + sha.slice(0, 10) + ' ' + location + '.'
      );
      return actionResult(
        'Checked out PR #' +
          number +
          ' at ' +
          sha +
          (rotate ? ' ' + location + '. Use relative paths in the new worktree' : '') +
          '. Inspect the new files and dependencies before running anything.',
        'changed'
      );
    };
    if (rotate && turn.native) {
      if (!canSwitchTurn(turn)) return said(fresh);
      turn.afterReply = {
        run: apply,
        success: 'PR #' + number + ' is in a fresh worktree. Your previous worktree was kept.',
        failure: 'Could not switch worktrees. Check the active session.'
      };
      record('chat.worktreeSwitch', { trigger: 'checkout-pr', outcome: 'pending' });
      return actionResult(
        'PR #' +
          number +
          ' at ' +
          sha.slice(0, 10) +
          ' is approved for a new worktree. End your reply now without edits or commands. Uuli will switch after your reply.',
        'read'
      );
    }
    return await apply();
  } catch {
    return said(
      'Could not verify the GitHub origin or fetch that PR. Check its number, repository access and GitHub CLI login in Folder settings > CLI access. Do not switch accounts globally.'
    );
  } finally {
    busy.delete(tree.folder);
  }
}
