import type { SourceKind } from '@uuli/contract';

/**
 * The Forgets under way in "What Uuli has read", one per source row. Each row keeps its own, so a
 * second Forget does not take over the first row's line, and the first to finish does not clear
 * the second's. A Forget clicked during a run is `waiting`: it waits for the run to end, and its
 * row says so until that Forget is done. One clicked with no run under way is `forgetting`.
 */
export type ForgetRows = Partial<Record<SourceKind, 'waiting' | 'forgetting'>>;

/** The rows with `id`'s Forget started, `running` saying whether a run was under way. */
export function forgetStarted(
  rows: ForgetRows,
  id: SourceKind,
  { running }: { running: boolean }
): ForgetRows {
  return { ...rows, [id]: running ? 'waiting' : 'forgetting' };
}

/** The rows with `id`'s Forget done, whether it worked or failed. The others are left as they are. */
export function forgetDone(rows: ForgetRows, id: SourceKind): ForgetRows {
  const next = { ...rows };
  delete next[id];
  return next;
}
