# Uuli asks for your folders when you expect it

Decision (2026-12-10, @joshxpierce): Uuli reads Desktop, Documents and Downloads only once macOS allows it, through Full Disk Access or the folder's own Allow. It brings up macOS's question only when the user can expect it: on their click in the first run's "Let Uuli see your files" step or in Settings, or as a run they started begins. A read that runs on its own (the code-folder search, the watcher, the fast reveal's scan) never opens a guarded folder that is not allowed, so it never asks. Every question is asked from a thread of its own with a time limit, so an unanswered one never holds the server.

Why: the access screen's search for code folders walked the home folder and listed Documents, Desktop and Downloads on the server's thread. That brought up three questions in a row while the user read another screen. Until they answered, the read waited, and with it the server. A "Don't Allow" given in that moment is kept by macOS and leaves those folders out of every reveal until the user finds Files and Folders in System Settings.

## How

- The first run asks right after the messages question. Full Disk Access is the first button, since one switch covers the folders, Screen Time and Safari. "Allow just these folders" asks for each folder in turn. Skip keeps them out and never asks again until the user allows one in Settings. The step does not show when Full Disk Access is on or every folder has its answer.
- A run waits up to 15 seconds for a folder never asked. One not answered in time is left out of that run and read by the next once allowed. A skipped or refused folder is left out without asking. The saved choice keeps every folder the user picked.
- Off the Mac, in a test and in a scratch copy, nothing asks and every folder reads as allowed.

Code: `apps/core/src/lib/server/folder-access.ts`, `routes/api/folder-access`, `lib/flow/AskFolders.svelte`, `lib/flow/Setup.svelte`, `lib/server/code-folders.ts`; test `apps/core/test/folder-access.test.ts`.
