Decision (2026-12-17, product owner): Offer a separate Git worktree per chat when starting a work session. Default to the current checkout for existing users. A folder can override either choice. Only the click to start creates a checkout.

A session command cannot create a linked checkout inside its sandbox. Uuli runs a separate restricted Git operation for the new branch and worktree under ~/Uuli Worktrees. For a new isolated checkout prefer the locally known origin/main, then local main, then the current commit. Show the selected base before starting. Never silently switch to a different base on failure. Do not fetch or install anything automatically. A failure leaves the original workspace unselected. Stop ends access and keeps files and branch for later. Resuming checks the link and asks again for command access. Deleting a chat never deletes work on disk.

See `apps/core/src/lib/server/live/worktree.ts` and `apps/core/src/lib/chats/WorkBar.svelte`.
