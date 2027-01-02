export type ChangeCounts = { staged: number; unstaged: number };

export type Removal =
  | {
      token: string;
      deleteToken: string;
      dirty: boolean;
      orphan?: boolean;
      counts?: ChangeCounts;
      /** The first few uncommitted files, and how many there are. */
      edited?: string[];
      edits?: number;
    }
  | { reason: string; counts?: ChangeCounts };

export type EndReview = {
  counts: ChangeCounts | null;
  choices: ('keep' | 'trash' | 'permanent')[];
};

// Git reports index and working copy changes independently. Untracked files
// count as unstaged. A partially staged path contributes to both counts.
export function changeCounts(entries: Iterable<string>): ChangeCounts {
  let staged = 0;
  let unstaged = 0;
  for (const entry of entries) {
    if (entry[0] === '!') continue;
    if (entry[0] !== ' ' && entry[0] !== '?') staged++;
    if (entry[1] !== ' ') unstaged++;
  }
  return { staged, unstaged };
}

export function endReview(cleanup?: Removal, direct?: ChangeCounts): EndReview {
  return {
    counts: (cleanup ? cleanup.counts : direct) ?? null,
    choices: cleanup && 'token' in cleanup ? ['keep', 'trash', 'permanent'] : ['keep']
  };
}
