Decision (2026-12-31, @joshxpierce): Keep worktrees for seven days after archive or deletion by default. In Manage worktrees the person can change the period or keep files indefinitely.

A chat can end while its files are still in use. Offer to stop selected work and review files again. Keep enough local checkout information to verify a copy after its chat is gone. Older copies without a retention record require manual review.

At startup and daily, move only verified clean, unused copies to Trash, including ignored files. Keep Git branches and commits. Leave changes, shared copies and uncertain cases for review. Restoring a chat takes its copies out of automatic cleanup.

See `apps/core/src/lib/server/live/worktree-tools.ts` and `apps/core/src/lib/settings/Worktrees.svelte`.
