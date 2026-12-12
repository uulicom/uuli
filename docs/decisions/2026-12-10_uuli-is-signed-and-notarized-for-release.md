# Uuli is signed and notarized for release

Decision (2026-12-10, @joshxpierce, the security pass): a release of Uuli.app is signed with New Altitude's Developer ID, so macOS names New Altitude as its developer, with the hardened runtime, and notarized and stapled by Apple. In a release, library validation stays on, and each program gets only the entitlements it uses. The ad-hoc build for one's own Mac stays as it was.

Why: Uuli holds Full Disk Access, Accessibility, Automation, the calendar, the microphone and the camera. The ad-hoc app turned library validation off for the whole app, so any library loaded into it would act with all of those grants. And an ad-hoc app is blocked by Gatekeeper on every Mac but the one that built it.

## What a release signs, and with what

1. **Every Mach-O file in the server.** `scripts/sign.ts` finds them by their first bytes, not their names, and signs each with the Developer ID, the hardened runtime and a secure timestamp, deepest first, before Tauri bundles. Today that is 49 files: onnxruntime's module and library, the calendar and scan helpers, Pocket TTS, and Postgres's programs, libraries and modules. An object file or another kind that cannot be signed stops the build.
2. **Node: JIT only** (`Entitlements.node.plist`). Without `allow-jit`, V8 stops at start. `allow-unsigned-executable-memory` is not needed: Node 24.22.1 ran JavaScript and WebAssembly under the hardened runtime with `allow-jit` alone (measured 10 Dec 2026).
3. **The calendar helper: the calendar only** (`Entitlements.calendar.plist`). It is the program that calls EventKit.
4. **Every other program and library: no entitlements.**
5. **The app: the microphone, the camera, the calendar and Apple Events** (`Entitlements.release.plist`). No JIT: the shell is compiled Rust, and WebKit compiles the page's JavaScript in its own processes.
6. **Node is not signed again by Tauri.** Tauri signs every `externalBin` with the app's entitlements, which would take JIT from Node. So a release brings Node in as a plain file (`bundle.macOS.files` in `tauri.release.conf.json`), already signed with its own.
7. **Notarized through Tauri.** Tauri submits the signed app and staples the ticket when `APPLE_ID`, `APPLE_PASSWORD` and `APPLE_TEAM_ID`, or `APPLE_API_KEY` and `APPLE_API_ISSUER`, are set. They live in the environment of the build, never in a file (hard rule 6).
8. **Checked after.** `codesign --verify --deep --strict` on the app; every Mach-O file with the hardened runtime and the app's team; no file with library validation off; the bundled Node runs JavaScript and WebAssembly and loads every native module; then `spctl --assess` and `stapler validate`.

## The ad-hoc build

The ad-hoc build keeps `Entitlements.plist` for the app and Node, `disable-library-validation` included. An ad-hoc signature has no team, so with library validation on, Node cannot load onnxruntime's module ("mapping process and mapped file (non-platform) have different Team IDs", measured 10 Dec 2026). That build never leaves the Mac that made it.

## What changes for a person

macOS remembers a permission against the app's signature. An ad-hoc signature changes with every build, so every new build asked again. A Developer ID signature stays the same across updates, so a grant given once lasts. The first release build on a Mac that ran an ad-hoc one asks once more.

Code: `apps/desktop/scripts/sign.ts` (tests in `apps/desktop/test/sign.test.ts`), `apps/desktop/src-tauri/Entitlements*.plist`, `apps/desktop/src-tauri/tauri.release.conf.json`; the steps are in `apps/desktop/CLAUDE.md`.
