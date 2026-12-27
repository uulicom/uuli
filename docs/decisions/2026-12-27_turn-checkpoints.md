Decision (2026-12-27, Josh): Keep a local before and after checkpoint for each agent turn with project file access. Let people inspect the changes and confirm a restore, with a separate warning for later edits.

A turn can make several changes across tools. Its boundary gives the person one place to review them. In Git, local refs keep both trees recoverable without disturbing staged work. Other folders use bounded private copies. Archiving or deleting the chat schedules cleanup. Local changes after the turn stay recoverable in Uuli's set-aside folder.

See `apps/core/src/lib/server/live/checkpoints.ts` and `apps/core/src/lib/server/live/checkpoint-review.ts`.
