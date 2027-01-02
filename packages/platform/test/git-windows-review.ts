// What the app passes to a cleanup after a person reviews the checkout.
import { join } from 'node:path';
import { localGit } from '../src/actions/git-windows-local.ts';
import {
  windowsTreeIdentity,
  type CheckoutReview,
  type WindowsTree
} from '../src/actions/git-windows.ts';

const status = ['status', '--porcelain=v1', '-z', '--ignored=matching'];
export async function reviewed(tree: WindowsTree): Promise<CheckoutReview> {
  const read = (words: string[]) => localGit(tree, tree.folder, words, 'inspect');
  const rows = (await read(status))!.split('\0').filter(Boolean);
  const files = rows.map((row) => row.slice(3).replace(/\/$/, ''));
  return {
    head: (await read(['rev-parse', '--verify', 'HEAD']))!.trim(),
    rows,
    identities: Object.fromEntries(
      await Promise.all(
        files.map(async (file) => [file, await windowsTreeIdentity(join(tree.folder, file))])
      )
    )
  };
}
export async function removeReviewed(tree: WindowsTree, review?: CheckoutReview) {
  return localGit(
    tree,
    tree.source,
    ['worktree', 'remove', '--force', '--', tree.folder],
    'remove',
    undefined,
    undefined,
    undefined,
    { review: review ?? (await reviewed(tree)) }
  );
}
