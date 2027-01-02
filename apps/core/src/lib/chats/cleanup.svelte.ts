import { toast } from '#lib/ui/toast.svelte.ts';

export type Choice = 'keep' | 'trash' | 'permanent';
type Tree = {
  chat: string;
  chats: string[];
  orphan?: boolean;
  name: string;
  parent?: string;
  active: boolean;
  choice: Choice;
} & (
  | { reason: string; retry?: boolean; sharing?: string }
  | { token: string; deleteToken: string; dirty: boolean }
);

type Review = {
  archiveFolder?: string;
  global: boolean;
  remember: boolean;
  automatic: boolean;
  warning: boolean;
  permanent: boolean;
  action: 'Archive' | 'Delete';
  ids: string[];
  folder?: string;
  stop?: string;
  activity?: string[];
  days?: number;
  trees: Tree[];
  count: number;
  workers: number;
  completed: number;
  resolve: (ok: boolean) => void;
};
export const cleanup = $state<{ review: Review | null; busy: boolean; error: string }>({
  review: null,
  busy: false,
  error: ''
});

// Give feedback while the server decides whether a review is needed.
export const checking = $state<{ ids: string[] }>({ ids: [] });

async function request(body: unknown) {
  const r = await fetch('/api/chats/bulk', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (!r.ok) throw new Error('Review failed');
  return r.json();
}

export type ArchivePreference = {
  remember: boolean;
  trashed?: boolean;
  permanent?: boolean;
  archiveFolder?: string;
  global?: boolean;
};

// Hold the original chat action until cleanup succeeds or the user chooses Keep.
export async function reviewTrees(
  ids: string[],
  action: Review['action'],
  folder?: string,
  preference?: ArchivePreference
): Promise<boolean> {
  if (!ids.length && !folder) return true;
  if (cleanup.review || cleanup.busy) return false;
  checking.ids = ids;
  cleanup.busy = true;
  cleanup.error = '';
  try {
    const {
      trees,
      workers,
      count,
      stop,
      activity,
      days,
      shortcut,
      permanent,
      archiveFolder
    }: { shortcut?: boolean; permanent?: boolean; archiveFolder?: string } & Pick<
      Review,
      'trees' | 'workers' | 'count' | 'stop' | 'days' | 'activity'
    > = await request({
      action: 'review-trees',
      ids,
      folder,
      operation: action
    });
    checking.ids = [];
    if (!trees.length && !workers && !stop && (action === 'Delete' || shortcut === true))
      return true;
    const automatic =
      action === 'Archive' && shortcut === true && trees.every((t) => eligible(t, stop));
    const compact =
      action === 'Archive' &&
      count === 1 &&
      !workers &&
      trees.length === 1 &&
      eligible(trees[0], stop);
    const pending = new Promise<boolean>((resolve) => {
      cleanup.review = {
        automatic,
        warning: false,
        permanent: automatic && permanent === true,
        archiveFolder,
        global: false,
        remember: false,
        action,
        ids: [...ids],
        folder,
        stop,
        activity,
        days,
        count,
        workers,
        completed: 0,
        trees: trees.map((t) => ({
          ...t,
          choice:
            automatic && permanent === true ? 'permanent' : automatic || compact ? 'trash' : 'keep'
        })),
        resolve(ok) {
          if (ok && preference && cleanup.review) {
            preference.remember = cleanup.review.remember && !!cleanup.review.archiveFolder;
            preference.global = cleanup.review.global;
            preference.archiveFolder = cleanup.review.archiveFolder;
            preference.permanent = cleanup.review.permanent;
            preference.trashed =
              cleanup.review.completed > 0 && cleanup.review.automatic && !cleanup.review.permanent;
          }
          resolve(ok);
        }
      };
    });
    if (automatic) {
      cleanup.busy = false;
      await confirmCleanup();
    }
    return pending;
  } catch {
    toast('Uuli couldn’t check for worktrees. Try again.');
    return false;
  } finally {
    checking.ids = [];
    cleanup.busy = false;
  }
}

function eligible(tree: Tree, stop?: string) {
  return !tree.orphan && (!('reason' in tree) || (!!stop && tree.retry === true));
}

export function compactArchive(review: Review) {
  return (
    review.action === 'Archive' &&
    review.count === 1 &&
    !review.workers &&
    review.trees.length === 1 &&
    eligible(review.trees[0], review.stop)
  );
}

export function setAllChoice(choice: Choice) {
  if (cleanup.busy || !cleanup.review) return;
  cleanup.review.remember = false;
  for (const tree of cleanup.review.trees) if (!('reason' in tree)) tree.choice = choice;
}

export function cancelCleanup() {
  if (cleanup.busy) return;
  cleanup.review?.resolve(false);
  cleanup.review = null;
}

export async function refreshCleanup() {
  const review = cleanup.review;
  if (!review || cleanup.busy) return;
  cleanup.busy = true;
  try {
    const fresh = await request({
      action: 'review-trees',
      ids: review.ids,
      folder: review.folder,
      operation: review.action
    });
    review.remember = false;
    review.trees = fresh.trees.map((tree: Tree) => {
      const old = review.trees.find((t) => t.name === tree.name);
      return {
        ...tree,
        choice:
          old && 'token' in old && 'token' in tree && old.token === tree.token ? old.choice : 'keep'
      };
    });
    review.archiveFolder = fresh.archiveFolder;
    review.global = false;
    review.stop = fresh.stop;
    review.activity = fresh.activity;
    review.days = fresh.days;
    review.count = fresh.count;
    review.workers = fresh.workers;
    cleanup.error = '';
  } catch {
    cleanup.error = 'Couldn’t refresh. Try again.';
  } finally {
    cleanup.busy = false;
  }
}

const interrupted = 'Cleanup interrupted. Check the folders before trying again.';

function conflicts(a: Tree, b: Tree) {
  return (
    a.name === b.name ||
    a.parent === b.name ||
    b.parent === a.name ||
    a.chats.some((id) => b.chats.includes(id))
  );
}

async function cleanChosen(review: Review) {
  const active = new Map<Tree, Promise<void>>();
  let failure: string | undefined;

  async function clean(tree: Extract<Tree, { token: string }>, mode: 'trash' | 'permanent') {
    try {
      const result = await request({
        action: 'clean-tree',
        ids: tree.chats,
        name: tree.name,
        mode,
        token: mode === 'trash' ? tree.token : tree.deleteToken
      });
      if (!result.ok) {
        tree.choice = 'keep';
        failure ??= result.message || interrupted;
        return;
      }
      review.completed++;
      review.trees = review.trees.filter((t) => t !== tree);
      if (result.warning) toast(result.warning);
    } catch {
      failure ??= interrupted;
    }
  }

  // Never pass a waiting row. On failure, drain both requests before allowing a retry.
  for (const tree of [...review.trees]) {
    if (tree.choice === 'keep' || 'reason' in tree) continue;
    while (active.size >= 2 || [...active.keys()].some((other) => conflicts(tree, other))) {
      await Promise.race(active.values());
    }
    if (failure) break;
    active.set(
      tree,
      clean(tree, tree.choice).finally(() => active.delete(tree))
    );
  }
  await Promise.all(active.values());
  return failure;
}

export async function enablePermanent() {
  const review = cleanup.review;
  if (!review?.warning || cleanup.busy) return;
  await confirmCleanup(true);
}

export async function confirmCleanup(confirmed = false) {
  const review = cleanup.review;
  if (!review || cleanup.busy) return;
  cleanup.busy = true;
  cleanup.error = '';
  const permanent =
    review.action === 'Archive' &&
    review.trees.length > 0 &&
    review.trees.every((t) => t.choice === 'permanent' && eligible(t, review.stop));
  if (
    permanent &&
    review.remember &&
    review.archiveFolder &&
    !(confirmed === true && review.warning)
  ) {
    review.warning = true;
    cleanup.busy = false;
    return;
  }
  review.warning = false;
  review.permanent = permanent;
  try {
    if (review.stop) {
      const { ids, folder, stop } = review;
      const fresh = await request({
        action: 'stop-review',
        ids,
        folder,
        stop,
        operation: review.action
      });
      const before = review.trees;
      const combined = review.automatic || compactArchive(review);
      const unchanged =
        (!review.automatic ||
          (fresh.shortcut === true &&
            (!before.length || (fresh.permanent === true) === permanent))) &&
        (review.automatic || review.archiveFolder === fresh.archiveFolder) &&
        fresh.trees.length === before.length &&
        fresh.trees.every(
          (tree: Tree) =>
            eligible(tree) &&
            before.some(
              (old) =>
                old.name === tree.name &&
                old.chats.length === tree.chats.length &&
                old.chats.every((id) => tree.chats.includes(id))
            )
        );
      const proceed =
        combined &&
        unchanged &&
        (review.automatic ||
          (review.remember && confirmed) ||
          before.every((t) => t.choice !== 'permanent'));
      review.trees = fresh.trees.map((tree: Tree) => ({
        ...tree,
        choice: proceed ? before[0].choice : 'keep'
      }));
      review.workers = fresh.workers;
      review.count = fresh.count;
      review.archiveFolder = fresh.archiveFolder;
      review.stop = undefined;
      review.days = fresh.days;
      if (!proceed) {
        review.remember = false;
        if (combined && !unchanged)
          cleanup.error =
            'Folders or worktrees changed, or files are still in use. Review the files again.';
        return;
      }
    }
    if (!permanent && !review.trees.every((t) => t.choice === 'trash' && eligible(t)))
      review.remember = false;
    const failure = await cleanChosen(review);
    if (failure) {
      review.remember = false;
      cleanup.error = failure;
      return;
    }
    review.resolve(true);
    cleanup.review = null;
  } catch {
    review.remember = false;
    cleanup.error = review.stop ? 'Work changed or couldn’t stop. Check again.' : interrupted;
  } finally {
    review.automatic = false;
    cleanup.busy = false;
  }
}
