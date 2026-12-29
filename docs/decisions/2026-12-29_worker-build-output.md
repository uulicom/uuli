Decision (2026-12-29, Codex, proposed for review). Give Mac team checks and local previews a disposable working directory for Node projects. Use installed packages from the read-only checkout. Refresh preview sources inside the same sandbox when files change.

Vite and Vitest need space to load configuration, cache dependencies and build. The worker can run the usual project commands while keeping generated output out of the files that go back to the team. Keep package installation, source edits, network access and approvals on their existing paths.

See `apps/core/src/lib/server/live/box.ts` and `desktop-box.ts`.
