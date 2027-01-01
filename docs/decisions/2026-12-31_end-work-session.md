Decision (2026-12-31, Uuli): Ending a work session always offers to keep the files. Offer Trash and permanent deletion only after verifying the isolated checkout. Each action needs its own fresh confirmation.

Count paths in the Git index and working copy separately. A partially staged file counts in both. Include untracked files with unstaged changes and omit ignored files. Show unavailable counts as unknown. These counts describe the checkout, including changes outside the chat.

A staged version may exist only in the index. Keep both versions and explain how to save the staged changes before reviewing again. Never clear a Git lock or change the index to enable cleanup.

See `apps/core/src/lib/end-review.ts` and `apps/core/src/lib/server/live/worktree.ts`.
