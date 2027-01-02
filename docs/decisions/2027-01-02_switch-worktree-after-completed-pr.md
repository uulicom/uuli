Decision (2027-01-02, Uuli): Keep the chat when moving to a fresh isolated worktree. Keep the earlier checkout, its edits and its branch registered for review and cleanup. A completed pull request stays in the chat’s history without blocking the next one.

In an approved isolated Auto project, a direct request for new work after a completed PR can start fresh. A numbered checkout can also start fresh when the current copy is no longer pristine. Require a clean checkout and no unresolved watch for an automatic switch. Otherwise ask before switching. Never replace a pending watch or an unresolved post-merge alert. Keep existing work in place while a team, preview or command is active.

Start a new session and drop checkout-specific grants. Native tools finish their reply before the switch because their process still runs in the old directory. Never run project setup or copy ignored files when preparing a PR checkout.

See `apps/core/src/lib/server/live/worktree.ts`, `checkout-pull.ts`, `mode.ts` and `pull-watch.ts`.
