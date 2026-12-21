Decision (21 Dec 2026, @joshxpierce): Let the user inspect a chat’s isolated worktree and act on it directly. A click in the header opens the verified directory in Terminal or the chosen editor, or copies its absolute path. Settings lists folders under ~/Uuli Worktrees, with chat actions only for this profile’s own checkouts. Creating a PR starts in the linked chat for review. Cleanup reuses the existing Trash confirmation.

A native change summary opens a local diff from the turn’s starting revision to the file now. A confirmed revert covers a single unstaged text change against HEAD, including edits made outside Uuli. Recheck the session, branch, revision, diff and file before writing. Keep the original for Undo. Leave staged changes, conflicts and incomplete reviews to Git.

See `apps/core/src/lib/server/live/checkout-file.ts` and `worktree-tools.ts`.
