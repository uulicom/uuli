# Every folder has a map, and decisions have their own files

Decision (2026-12-05, @joshxpierce):

1. `AGENTS.md` at the root points to the root `CLAUDE.md`, so every agent starts in the same place.
2. Every folder an agent works in has a `CLAUDE.md` saying what lives there: each top-level folder, each workspace, each tool under `tools/`, and each deeper folder with contracts of its own (in `apps/core/src/lib/server/`, the folders with a contract other code relies on or about 800 lines or more). A smaller folder gets one line in its parent's `CLAUDE.md`. A pass-through folder gets none.
3. Each `CLAUDE.md` names the `CLAUDE.md` files directly below it, one line each: the path and what lives there.
4. Decisions live only in `docs/decisions/`, one ruling per file. A `CLAUDE.md`, a comment or a plan may point to a decision file; it never holds the ruling or its why. No file lists the decisions.

Why: wordy, scattered context makes agents wander and assume wrong. A map in each folder gets an agent to the right place fast. One file per decision lets parallel branches add decisions without editing a shared file: `apps/core/CLAUDE.md` had been edited on both sides of 67 merges, and 27 of them conflicted.
