# A scratch copy reads no real home

Decision (2026-11-19, @joshxpierce): only the app (`UULI_APP=1`) and the owner's dev server read the real home folder. `UULI_SCAN_HOME` points a copy at a synthetic home. Any other copy on its own `UULI_HOME`, and any sandbox (unless `UULI_SCAN_HOME` names a home), reads none: no Photos, no scan, no watcher.

Why: scratch copies are for screenshots, tests and other agents, so they must never show a real person's data.

Code: `apps/core/src/lib/server/homes.ts` (`readHome`, the server's only call to `homedir()`).
