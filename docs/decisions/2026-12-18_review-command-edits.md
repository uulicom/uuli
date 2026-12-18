Decision (18 Dec 2026, @joshxpierce): Track existing edits per path. Let the user explicitly include current regular project files from overlapping edits and incomplete commands. When a chat needs confirmation for a requested local commit, show the files and message before proceeding.

One command can touch a mixture of clean and already edited files. Keep ambiguous edits out of automatic commits. Recheck the selection, session, branch and file versions before committing.

See `apps/core/src/lib/server/live/changes.ts`.
