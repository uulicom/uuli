# Automatic saving in approved folders

Decision (2026-12-17, owner). A person can let Uuli create and edit requested documents and web pages in a chosen everyday folder for one chat or for all chats. This includes work after reading other sources. Without that choice, the existing review rules and direct request shortcuts stay in effect.

Research can take many passes. A person can approve the destination once instead of reviewing every revision. Outside content can influence a change, so the choice names the folder and explains the risk. The user's own request, file checks, journal and Undo still apply. Code, commands, moves, deletes and sensitive files get no new permission. Revocation applies to future writes and a pending proposal still needs its own approval.

See `apps/core/src/lib/server/live/file-saving.ts`, `live/writes.ts`, `routes/api/live-writes/+server.ts` and `lib/chats/FileSaving.svelte`.
