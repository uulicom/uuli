# A scratch copy never acts on this Mac

Decision (2026-12-06, @joshxpierce: blind testers may draft but never send or buy): a copy on its own `UULI_HOME` that is not the app (`isScratchCopy`) never sends a message, never pastes into another app, and reads only the home sources (`HOME_SOURCES`: git, AI sessions, browser, files, messages, calendar), and only folders inside its own home. Installed apps, the system, tools, screenshots and music stay unread, whatever its switches say. Its drafts and exports go into its own home, never this Mac's Documents. Its secrets stay in its own process, never the Mac's Keychain.

Why: scratch copies are driven by other agents, the blind testers among them. The person a copy shows is invented, so nothing it does may reach the real Mac's apps, files or contacts. This adds to `2026-11-19_a-scratch-copy-reads-no-real-home.md`, which keeps its real home unread.

Code: `apps/core/src/lib/server/homes.ts` (`isScratchCopy`, `homeOnly`), used by `ready/index.ts` (send), `overlay.ts` (paste), `sources/scan.ts` (the scan), `drafts.ts` and `export.ts` (where files go) and `hooks.server.ts` (secrets). A sandboxed process is left to its own refusals, since tests bring fake scanners.
