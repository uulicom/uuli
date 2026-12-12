# organize

Organize's cleanup plan, and the one journal of everything Uuli changes on the Mac, with Undo. Paths are from `apps/core/`.

## Organize

Decision: `docs/decisions/2026-11-19_uuli-organizes-with-approval-and-undo.md`.

- `/organize` turns the picked everyday folders into a cleanup plan (`lib/server/organize/`: `scan.ts`, `plan.ts`, `apply.ts`; routes under `/api/organize/`): older versions, installers for installed apps, second copies, old screenshots, unopened big videos, files of a known project or topic.
- Everyday folders are `everydayRoots`: on the Mac by name (Downloads, Desktop, Documents, Movies, Pictures), elsewhere the system's own folders (`userFolder` in `@uuli/platform`).
- Only loose files directly in a picked folder, never anything under 30 days old except duplicates.
- Apply works only on the latest plan after the page's confirm. An approval names its plan id and files; a rebuilt plan or empty list is refused.
- Each file is re-checked (path, size, date, not a symlink, not cloud-only, not open, not locked). Moves add " 2" on a clash. Trash goes through Finder so Put Back works (the Recycle Bin on Windows). An intent line is written before each move; every batch is journaled with Undo.
- A cloud-only file is never planned or moved (`cloudOnlyFiles`, `cloudOnly` in `@uuli/platform`): on the Mac an iCloud file with no blocks on disk, on Windows OneDrive's online-only mark, never blocks (NTFS reports 0 for small files). A check that cannot run skips the file.
- Every name shown passes `visibleName` (hidden characters and line separators are marked).
- Group titles use every built-in guardrail category, whatever the switches say, so a private name never becomes a folder title.
- On Linux only moves run: the Trash answers its reason and nothing counts as open or locked. Folders on the page use `/` on every system.
- Tests: `node --test test/organize.test.ts`. The Trash test uses the real Trash and plays its sound, so it runs only with `UULI_FINDER_TEST=1`.

## What Uuli changes

Decision: `docs/decisions/2026-11-23_uuli-acts-for-you.md`.

- One journal, `UULI_HOME/organize/journal.jsonl` (`lib/server/organize/apply.ts`), holds everything Uuli changes: Organize's moves and Make's drafts.
- A draft is a `write` batch (`writeStep`; `writeDraftFile` writes at the path `writeStep` picked): batch line, intent line (path, size, hash), the file written hidden beside its place and linked in only when complete (a link never replaces a file), a file line, then `complete`. Never its words.
  - After a crash before the file line, the draft is listed with Undo only while its file still has the intent's hash.
  - Any write error gets `complete` with no file line, so `fold` never claims that place. A taken name leaves nothing of Uuli's.
  - A write cut off partway leaves only the hidden file; the next write of that draft overwrites it.
- `fileKey` is the one key for a file in every Undo site: its `from`, or for a draft its `to`.
- Undo writes an `undo-intent` line first. A draft's Undo trashes it through Finder, only while its hash matches. `undoBatch` takes a `trash` seam so tests never reach Finder.
- `/api/organize/journal` returns every batch; `?only=organize` leaves out drafts (Organize's History). Settings' "What Uuli changed" (`lib/settings/WhatChanged.svelte`) lists all with Undo.
- `drafts.ts` `draftsDir` picks the folder per write (`documentsSyncs`), and the draft says which.
