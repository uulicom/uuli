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
  | {
      token: string;
      deleteToken: string;
      dirty: boolean;
      edited?: string[];
      edits?: number;
    }
);

type Review = {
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

async function request(body: unknown) {
  const r = await fetch('/api/chats/bulk', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (!r.ok) throw new Error('Review failed');
  return r.json();
}

// Hold the original chat action until cleanup succeeds or the user chooses Keep.
export async function reviewTrees(
  ids: string[],
  action: Review['action'],
  folder?: string
): Promise<boolean> {
  if (!ids.length && !folder) return true;
  if (cleanup.review || cleanup.busy) return false;
  cleanup.busy = true;
  cleanup.error = '';
  try {
    const {
      trees,
      workers,
      count,
      stop,
      activity,
      days
    }: Pick<Review, 'trees' | 'workers' | 'count' | 'stop' | 'days' | 'activity'> = await request({
      action: 'review-trees',
      ids,
      folder,
      operation: action
    });
    if (!trees.length && !workers) return true;
    return new Promise((resolve) => {
      cleanup.review = {
        action,
        ids: [...ids],
        folder,
        stop,
        activity,
        days,
        count,
        workers,
        completed: 0,
        trees: trees.map((t) => ({ ...t, choice: 'keep' })),
        resolve
      };
    });
  } catch {
    toast('Uuli couldn’t check for worktrees. Try again.');
    return false;
  } finally {
    cleanup.busy = false;
  }
}

export function setAllChoice(choice: Choice) {
  if (cleanup.busy || !cleanup.review) return;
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
    review.trees = fresh.trees.map((tree: Tree) => {
      const old = review.trees.find((t) => t.name === tree.name);
      return {
        ...tree,
        choice:
          old && 'token' in old && 'token' in tree && old.token === tree.token ? old.choice : 'keep'
      };
    });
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

export async function confirmCleanup() {
  const review = cleanup.review;
  if (!review || cleanup.busy) return;
  cleanup.busy = true;
  cleanup.error = '';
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
      review.trees = fresh.trees.map((tree: Tree) => ({ ...tree, choice: 'keep' }));
      review.stop = undefined;
      review.days = fresh.days;
      return;
    }
    const failure = await cleanChosen(review);
    if (failure) {
      cleanup.error = failure;
      return;
    }
    review.resolve(true);
    cleanup.review = null;
  } catch {
    cleanup.error = review.stop ? 'Work changed or couldn’t stop. Check again.' : interrupted;
  } finally {
    cleanup.busy = false;
  }
}
