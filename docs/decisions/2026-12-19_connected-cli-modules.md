# Loading installed modules for a connected CLI

Decision (2026-12-19, Codex). When a connected CLI runs from a project’s node_modules/.bin, the sandbox lets it load ordinary JavaScript modules in that dependency tree even when the module name contains a word like “credential”. Keep the other file restrictions in force, including those on environment files, Git data and private keys. In Developer Mode allow build output in the selected checkout and temporary caches. Keep identity checks and other sessions read-only.

A filename filter was preventing installed tools from loading their own authentication code, even for help. Report file access and missing module errors to the agent using fixed descriptions so a masked error line still gives the agent a useful next step. Report the scope of the saved connection separately from work session access.

See `apps/core/src/lib/server/live/box.ts` and `cli-setup.ts`.
