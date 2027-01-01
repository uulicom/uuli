import type { EndChoiceId, WorkSession, WorkView } from './work.svelte.ts';

export type LockKind = 'none' | 'staged' | 'answering' | 'git-lock' | 'external';

export interface EndReviewState {
  open: boolean;
  choice: EndChoiceId;
  snapshot: WorkSession | null;
  reviewKey: string;
}

export function initialEndReviewState(): EndReviewState {
  return { open: false, choice: 'keep', snapshot: null, reviewKey: '' };
}

export function hasEndingReview(session: WorkSession | null | undefined): boolean {
  if (!session) return false;
  return session.endReview !== undefined || (session.isolated && session.cleanup !== undefined);
}

/** Stable key for the reviewed end-session snapshot so any token, count, or choice change resets destructive picks. */
export function endReviewKey(session: WorkSession | null | undefined): string {
  if (!session || !hasEndingReview(session)) return '';
  const review = session.endReview
    ? {
        counts: session.endReview.counts
          ? { staged: session.endReview.counts.staged, unstaged: session.endReview.counts.unstaged }
          : null,
        choices: [...session.endReview.choices]
      }
    : null;
  const cleanup = session.cleanup
    ? 'token' in session.cleanup
      ? {
          kind: 'tokens',
          token: session.cleanup.token,
          deleteToken: session.cleanup.deleteToken,
          dirty: session.cleanup.dirty,
          orphan: Boolean(session.cleanup.orphan),
          counts: session.cleanup.counts
            ? { staged: session.cleanup.counts.staged, unstaged: session.cleanup.counts.unstaged }
            : null
        }
      : {
          kind: 'reason',
          reason: session.cleanup.reason,
          counts: session.cleanup.counts
            ? { staged: session.cleanup.counts.staged, unstaged: session.cleanup.counts.unstaged }
            : null
        }
    : null;
  return JSON.stringify({
    id: session.id,
    isolated: session.isolated,
    review,
    cleanup
  });
}

/**
 * Preserves a reviewed ending snapshot across background refreshes (`ending=false`) for the same
 * chat and session, while invalidating it whenever the chat or session changes or a fresh ending
 * review arrives.
 */
export function mergeWorkView(
  prevChat: string,
  prevView: WorkView | null,
  nextChat: string,
  nextView: WorkView,
  ending: boolean
): WorkView {
  if (ending) return nextView;
  if (
    prevChat === nextChat &&
    prevView?.session &&
    nextView.session &&
    prevView.session.id === nextView.session.id
  ) {
    const cleanup = nextView.session.cleanup ?? prevView.session.cleanup;
    const endReview = nextView.session.endReview ?? prevView.session.endReview;
    if (cleanup !== nextView.session.cleanup || endReview !== nextView.session.endReview) {
      return {
        ...nextView,
        session: { ...nextView.session, cleanup, endReview }
      };
    }
  }
  return nextView;
}

/**
 * Applies a fresh `?ending=1` review on top of a newer background refresh for the same session,
 * or discards it if the session changed while the review was in flight.
 */
export function mergeEndingSnapshot(
  currentView: WorkView | null,
  endingView: WorkView
): WorkView | null {
  if (
    !currentView?.session ||
    !endingView.session ||
    currentView.session.id !== endingView.session.id
  ) {
    return null;
  }
  return {
    ...currentView,
    session: {
      ...currentView.session,
      cleanup: endingView.session.cleanup,
      endReview: endingView.session.endReview
    }
  };
}

export function applyEndingReview(
  state: EndReviewState,
  expectedSessionId: string,
  view: WorkView | null,
  openOnSuccess: boolean
): { state: EndReviewState; ok: boolean } {
  if (view && (!view.session || view.session.id !== expectedSessionId)) {
    return { state: initialEndReviewState(), ok: false };
  }
  if (!view?.session || !hasEndingReview(view.session)) {
    return {
      state: state.open ? { ...state, choice: 'keep' } : { ...state, open: false, choice: 'keep' },
      ok: false
    };
  }
  const nextKey = endReviewKey(view.session);
  const changed = state.reviewKey !== '' && state.reviewKey !== nextKey;
  return {
    state: {
      open: openOnSuccess ? true : state.open,
      choice: openOnSuccess || changed ? 'keep' : state.choice,
      snapshot: view.session,
      reviewKey: nextKey
    },
    ok: true
  };
}

export function reconcileSessionUpdate(
  state: EndReviewState,
  session: WorkSession
): EndReviewState {
  if (!state.snapshot) return state;
  if (session.id !== state.snapshot.id) {
    return initialEndReviewState();
  }
  if (!hasEndingReview(session)) {
    return {
      ...state,
      snapshot: {
        ...session,
        cleanup: state.snapshot.cleanup,
        endReview: state.snapshot.endReview
      }
    };
  }
  const nextKey = endReviewKey(session);
  const changed = state.reviewKey !== '' && state.reviewKey !== nextKey;
  return {
    ...state,
    choice: changed ? 'keep' : state.choice,
    snapshot: session,
    reviewKey: nextKey
  };
}

export function activeReviewedSession(
  state: EndReviewState,
  session: WorkSession
): WorkSession | null {
  return state.snapshot && state.snapshot.id === session.id ? state.snapshot : null;
}

export interface EndSessionSummary {
  staged: number;
  unstaged: number;
  dirty: boolean;
  unavailable: boolean;
  separateGitReview: boolean;
  needsReview: boolean;
  cleanupLocked: boolean;
  lockKind: LockKind;
  lockReason: string;
  canTrash: boolean;
  canDeletePermanently: boolean;
  orphan: boolean;
}

/**
 * Normalizes End Work Session review state from `session.endReview` (`GET ?ending=1`)
 * and `session.cleanup`. Keep is always available and default; staged changes protect
 * cleanup so index-only versions are never lost.
 */
export function summarizeEndReview(session: WorkSession, answering: boolean): EndSessionSummary {
  const review = session.endReview;
  const cleanup = session.cleanup;
  const counts = review ? review.counts : cleanup?.counts;

  const selectableExclusions = session.exclusions
    .filter((group) => group.selectable)
    .flatMap((group) => group.paths).length;
  const separateGitReview = session.excluded > selectableExclusions;

  const unavailable = review ? counts === null : Boolean(session.unavailable && !counts);
  const staged = Math.max(0, counts?.staged ?? 0);
  const fallbackTotal = session.files.length + session.excluded;
  const unstaged = counts
    ? Math.max(0, counts.unstaged)
    : unavailable
      ? 0
      : Math.max(0, fallbackTotal);
  const orphan = Boolean(cleanup && 'orphan' in cleanup && cleanup.orphan);

  const cleanupDirty = Boolean(cleanup && 'dirty' in cleanup && cleanup.dirty);
  const dirty = staged > 0 || unstaged > 0 || cleanupDirty;
  const needsReview = dirty || unavailable || separateGitReview;

  if (!session.isolated) {
    return {
      staged,
      unstaged,
      dirty,
      unavailable,
      separateGitReview,
      needsReview,
      cleanupLocked: false,
      lockKind: 'none',
      lockReason: '',
      canTrash: false,
      canDeletePermanently: false,
      orphan: false
    };
  }

  const hasTokens = Boolean(cleanup && 'token' in cleanup && cleanup.token && cleanup.deleteToken);
  const rawReason = cleanup && 'reason' in cleanup ? cleanup.reason : '';
  const stagedLocked = staged > 0 || /staged/i.test(rawReason);
  const gitLocked = /\b(index\.lock|HEAD\.lock|locked|unlock)\b/i.test(rawReason);

  if (answering) {
    return {
      staged,
      unstaged,
      dirty,
      unavailable,
      separateGitReview,
      needsReview,
      cleanupLocked: true,
      lockKind: 'answering',
      lockReason: 'Finish or stop the answer before cleaning up this worktree.',
      canTrash: false,
      canDeletePermanently: false,
      orphan
    };
  }

  const choices = review?.choices;
  const canTrash = hasTokens && !stagedLocked && (!choices || choices.includes('trash'));
  const canDeletePermanently =
    hasTokens && !stagedLocked && (!choices || choices.includes('permanent'));
  const cleanupLocked = !canTrash && !canDeletePermanently;

  if (cleanupLocked) {
    const lockReason =
      rawReason ||
      (stagedLocked
        ? 'Git has staged changes. Keep the files, or save the staged versions in a commit and review again.'
        : 'Uuli couldn’t verify this worktree for cleanup.');
    return {
      staged,
      unstaged,
      dirty,
      unavailable,
      separateGitReview,
      needsReview,
      cleanupLocked: true,
      lockKind: stagedLocked ? 'staged' : gitLocked ? 'git-lock' : 'external',
      lockReason,
      canTrash: false,
      canDeletePermanently: false,
      orphan
    };
  }

  return {
    staged,
    unstaged,
    dirty,
    unavailable,
    separateGitReview,
    needsReview,
    cleanupLocked: false,
    lockKind: 'none',
    lockReason: '',
    canTrash,
    canDeletePermanently,
    orphan
  };
}

export function buildEndSessionPayload(
  session: WorkSession,
  choice: EndChoiceId,
  answering: boolean
): Record<string, unknown> | null {
  if (!session.isolated || choice === 'keep') {
    return { stop: true, session: session.id };
  }
  const summary = summarizeEndReview(session, answering);
  const cleanup = session.cleanup;
  if (!cleanup || !('token' in cleanup)) return null;
  if (choice === 'trash') {
    if (!summary.canTrash) return null;
    return { stop: true, session: session.id, trash: cleanup.token };
  }
  if (!summary.canDeletePermanently) return null;
  return { stop: true, session: session.id, deletePermanently: cleanup.deleteToken };
}

export function endSessionCopy(
  choice: EndChoiceId,
  isolated: boolean,
  trashWord: string
): { title: string; confirm: string; danger: boolean } {
  if (!isolated || choice === 'keep') {
    return {
      title: 'End this work session?',
      confirm: 'End session',
      danger: false
    };
  }
  if (choice === 'permanent') {
    return {
      title: 'Permanently delete this worktree?',
      confirm: 'Delete Permanently',
      danger: true
    };
  }
  return {
    title: 'End session and move worktree to ' + trashWord + '?',
    confirm: 'Move to ' + trashWord,
    danger: false
  };
}
