import { previewPath } from '../../chats/development.ts';
import { hasToken } from '../gate/stand-ins.ts';
import type { GitSnapshot } from '../workflows/git-handoff.ts';
import { workerPublishCommand } from './worker-grants.ts';
import { cleanPreview, previewHead, snapshotWorktreeTree, type Worktree } from './worktree.ts';

// A command must come from an actual, successful dev_server launch. Keep it
// on the host, never in the summary, the model's report or a public result.
export type PreviewRecipe = { command: string; path: string };
export type PreviewProof = PreviewRecipe & { token: string; tree: string };
export type DeliveredPreview = PreviewRecipe & {
  token: string;
  commit: string;
  branch: string;
  attempt: number;
};

export function recipeFor(command: string | undefined, path: string): PreviewRecipe | undefined {
  if (
    !command ||
    command.length > 500 ||
    typeof path !== 'string' ||
    !previewPath(path) ||
    hasToken(command) ||
    workerPublishCommand(command)
  )
    return;
  // One foreground command, optionally rooted in a relative subdirectory.
  // Values are never sourced from a manifest, log, or previous port number.
  const args = command
    .replace(/^cd (?:\.\/)?[\w@.-]+(?:\/[\w@.-]+)* && /, '')
    .replaceAll('{port}', '12345');
  if (
    command.includes('..') ||
    !/^[\w.@-][\w./@:= -]*$/.test(args) ||
    /(?:token|secret|password|api[-_]?key|authorization|credential|private[-_]?key)\b/i.test(
      args
    ) ||
    args.split(' ')[0].includes('=')
  )
    return;
  return { command, path };
}

export function previewTree(folder: string) {
  return snapshotWorktreeTree(
    folder,
    (file) => !/(^|\/)(node_modules|target\/\.uuli-cargo|\.venv\/uuli-packages)(\/|$)/.test(file)
  );
}

export async function verifiedDelivery(
  proof: PreviewProof,
  tree: Worktree,
  snapshot: GitSnapshot,
  attempt: number
): Promise<DeliveredPreview | undefined> {
  if (
    snapshot.branch !== tree.branch ||
    snapshot.worktreePath !== tree.folder ||
    !(await cleanPreview(tree)) ||
    (await previewHead(tree)) !== snapshot.commit ||
    (await previewTree(tree.folder)) !== proof.tree
  )
    return;
  const { command, path, token } = proof;
  return { command, path, token, commit: snapshot.commit, branch: tree.branch, attempt };
}
