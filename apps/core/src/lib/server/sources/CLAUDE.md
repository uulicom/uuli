# sources

The sources Uuli reads into the log, one per scan kind: what Settings lists under "What Uuli has read" and what Forget takes. Every read goes through `read.ts`: events since the source's cursor pass the door, the cursor and read time are saved, gaps noted, and the processors run. Paths are from `apps/core/`.

- `scan.ts`: the scan as a source. Only a full read writes `gone`. A page or site the user forgot is dropped from what the scanners found before anything else sees it (`withoutForgotten` in `../item-marks.ts`); the door drops a later visit of it the same way.
- `messages.ts`, `visits.ts`, `files.ts`, `agents.ts`, `calendar.ts`, `front.ts`: the watcher's live readers (`../watch/CLAUDE.md`).
- `gaps.ts`: what the last read of each kind left unread (`read-gaps`); `gapLine` never names a path or person.
- `jump.ts`: where a time-cursor source starts after a breather or a turn-on.
- `floors.ts`: the reset floors (below).

**Settings the watcher and the sources keep**

- `watch`: only the switches and the last sweep: on, `pausedUntil` (year 9999 means until resumed), `aiSort` (on until the user flips it, `aiSortChosen`), `started`, `lastSweep`, what the sweep did.
- `sources`: each source's cursor and `firstRead` (`firstReadAt`; never set by a read with its switch off). Forget clears `firstRead` and keeps cursors (`forgetFirstRead`).
- `last-read`: when each scan kind last finished a read. `processors`: each processor's place.

**Readers**

- Pages visited: the page title only with "Searches and pages" on (`readVisits`), else the site. Only visits the browser scan counts (funnel's `countedSql`: no synced visits, no redirect hops). On Windows from each profile's History (`chromiumProfiles`), copied first, only when the History or its WAL or journal changed since the last sweep.
- Files changed, Mac and Windows: names and dates only, never contents (a OneDrive online-only file is never downloaded), 80 files per folder, skipping hidden, system, lock, link and dependency or build entries. Nothing in Uuli's own data and log folders (`uuliHome`, `logsDir`) is noted, nor on Windows anything under the home's AppData.
  - Off the Mac, `watch/file-events.ts` keeps one recursive `fs.watch` per picked folder (at most 5,000 paths between sweeps). A folder is walked instead (`watch/changed.ts`, at most 20,000 entries or 1.5 s) when its watcher is new, failed, overflowed or saw the folder replaced. Watchers live on `globalThis.uuliFileNotices` so a `vite dev` reload reuses them, and close on a breather, on off, or when files are off.
- Messages (`docs/decisions/2026-12-08_messages-read-newest-first-and-say-what-they-missed.md`): Messages and WhatsApp are read newest first in batches (`readDown`). A first read takes the last `RECENT_DAYS` (90) whole and leaves the rest of the year to later reads (`back` in the cursor: rows below where it began, at most 100,000 for Messages and 40,000 for WhatsApp a read), so no row between is skipped and `passed` never counts one still to read. A look-back read takes its recent days whole and reads rows above the cursor whatever their date. Alerts still read two days back, oldest first. Each read notes how each chat app and Contacts went (`chat-reads.ts`, setting `chat-reads`, states and dates only), said under Settings' Messages row and on the run screen's messages line (`chatReadNotes`): an app refused or failed, an app that gave nothing or is far behind while another read, Contacts refused or holding no cards. On Windows the messages switch reads chat app alerts alone (funnel's `readAlerts`); Messages, WhatsApp and Contacts read nothing there, and moving to now uses the newest toast (`windowsAlertCursor`). Each store's newest row is looked up only where its reader works (`newestRow`).

**The core swap's one-time reset** (`packages/memory/src/once.ts`, step `core-swap-reset`) runs once per database after the schema opens.

- It clears the old nodes, edges, runs, reveals, log, saved summary and Mirror, and takes the old cursors out of `watch` and `writing-state`, so the next scan rebuilds memory. It keeps keepers, moments, chats, writing, guardrails and the user's settings.
- Before they go, it copies the cursors into `reset-floors` (`lib/server/sources/floors.ts`). The rebuild still logs a year of messages, but the day, list and writing processors and the visits source skip what is at or below the old cursors, so nothing the old watcher passed over (a breather included) reaches the Day or the list. A breather spanning the update ends with `setWatch` raising the floors to now. With no old cursor, no floor is written.
- A database that had a run or reveal gets a `core-swap` setting for `/api/reveal`.
