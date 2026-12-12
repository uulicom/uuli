Decision (2026-12-10, @joshxpierce, the launch): Uuli launches for the Mac only: Apple Silicon, macOS 13 or later. The Windows code stays in the repo and builds, but it is experimental and unsupported: no release ships for Windows, and nothing promises it works.

Why: CI runs on macOS only, and nobody has run the Windows build since late November, while the app kept changing. Calling it supported would promise what nobody checks. Making Windows supported needs a Windows CI job and a checked installer first.

Code: `bundle:windows` in `apps/desktop/package.json`; what works where, `packages/platform/src/capabilities.ts`.
