Decision (27 Dec 2026, @joshxpierce): A person can link up to eight registered repositories to a project, select which to branch in isolated worktrees, move reviewed unstaged edits and rebase a stack after previewing the affected branches.

Links grant no file or command access. Check project identities and normal file permissions separately on each checkout. A start creates a primary work session and optional companion copies for review. Keep partial checkouts for recovery. Moving edits requires separate selection, verification in a clean copy and a local recovery image before touching the source.

Replay linear local history parent first. Stop on an overlap before moving any branch, reject unsupported Git features, and retain a local backup ref on success. Never run hooks, push branches or publish reviews during this operation.

See `apps/core/src/lib/server/live/workspace-group.ts` and `packages/platform/src/actions/git-stack.ts`.
