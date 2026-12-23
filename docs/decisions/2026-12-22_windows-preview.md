Decision (2026-12-22, @joshxpierce): Prepare per-user Windows x64 and Arm64 previews for internal evaluation. As of 2026-12-23, sign draft builds with Azure for install testing. Local builds remain unsigned. Keep the public launch on the Mac. The first signed Windows release is a separate human decision.

Why: We need to try the installed app, the local reveal and the sources actually available on Windows before promising support. Use the existing privacy switches and the Windows credential store. Keep unsupported actions unavailable and distinguish notification previews from full conversations.

Code: `docs/windows-preview.md`, `.github/workflows/windows.yml`, `apps/desktop/scripts/bundle-windows.ts` and `packages/platform/src/capabilities.ts`.
