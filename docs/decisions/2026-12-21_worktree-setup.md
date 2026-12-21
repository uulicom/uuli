Decision (21 Dec 2026, @joshxpierce): A folder using Developer Mode can share ignored build folders and a Cargo target with fresh isolated worktrees. Saving a setup command authorizes that command to run as the Mac user with network access when the worktree starts with commands enabled. Show the permission before saving, bind it to the project, record the command request before running and keep its text and output out of diagnostics.

A new checkout can start from a selected local or origin branch at the exact commit shown. Leave PR checkout requests pristine. Never overwrite files to set up a worktree. A failed setup leaves the checkout available for inspection.

Folder settings can offer to move clean, ended Uuli worktrees to Trash together after checking that their commits are included in the local base. Check again on the click. Leave branches and commits intact.

See `apps/core/src/lib/server/live/worktree.ts` and `apps/core/src/lib/chats/CheckoutSettings.svelte`.
