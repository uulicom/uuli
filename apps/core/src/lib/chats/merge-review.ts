// What the Diff view shows for a team merge that stopped, and its words.
export type MergeFile = {
  path: string;
  kind: 'both' | 'added' | 'deleted-here' | 'deleted-there';
  own: boolean;
  choice: 'mine' | 'worker' | 'manual' | null;
  edited: boolean;
  hash: string | null;
};
export type MergeReview = {
  task: string;
  state: 'conflict' | 'interrupted' | 'locked' | 'denied' | 'stopped';
  token: string;
  project: string;
  worker?: string;
  files: MergeFile[];
  edited: string[];
  /** Workers whose branch no longer ends at the work this merge was given. */
  moved: string[];
  held: string[];
  message?: string;
  changedFiles: { path: string; added?: number; removed?: number }[];
};

export const unresolved = (review: MergeReview) => review.files.filter((f) => !f.choice);

/** Stay on a file until it has a choice, then move to the next one without. */
export function nextFile(review: MergeReview, current?: string) {
  const open = unresolved(review);
  const at = review.files.findIndex((f) => f.path === current);
  const after = review.files.slice(at + 1).find((f) => !f.choice);
  return (
    open.find((f) => f.path === current)?.path ??
    after?.path ??
    open[0]?.path ??
    (at < 0 ? review.files[0]?.path : current)
  );
}

export function conflictWords(file: MergeFile, worker?: string) {
  const other = worker ? `“${worker}”` : 'the worker';
  const here = file.own ? 'You' : 'Work already merged here';
  const choose = ' Choose one version for this file or combine the edits yourself.';
  if (file.kind === 'added') return `${here} and ${other} both added ${file.path}.${choose}`;
  if (file.kind === 'deleted-here')
    return `${here} deleted ${file.path}, and ${other} changed it. Choose whether to keep it.`;
  if (file.kind === 'deleted-there')
    return `${here} changed ${file.path}, and ${other} deleted it. Choose whether to keep it.`;
  return `${here} and ${other} both changed ${file.path}.${choose}`;
}

export function movedWords(moved: string[]) {
  const who = names(moved.map((name) => `“${name}”`));
  return `${who} changed after this merge started. Ask for the merge again in the team’s chat to use the latest work.`;
}

export function choiceLabel(file: MergeFile, side: 'mine' | 'worker') {
  if (side === 'mine')
    return file.kind === 'deleted-here'
      ? 'Keep it deleted'
      : file.own
        ? 'Keep mine'
        : 'Keep current';
  return file.kind === 'deleted-there' ? 'Delete the file' : 'Use worker’s file';
}

export function names(files: string[], total = files.length) {
  if (total <= 2) return files.join(' and ');
  return `${files[0]}, ${files[1]} and ${total - 2} more`;
}
