Decision (2026-12-29, @joshxpierce). In Auto, run project commands and temporary previews in the worker’s live isolated Git worktree. Keep that directory and per-command scratch writable. Build tools need to create caches, update manifests and serve changes immediately.

Require a current worker grant for the same session, branch and project. Keep direct folders, Ask sessions and legacy approvals separate. Use the Mac sandbox, Windows AppContainer job or Linux Landlock and seccomp helper. Reject an invalid registration or failed isolation. Keep the source project, Git database and personal files outside the worker’s write access. On Windows the host uses the restricted local object store for snapshots and separate integration branches. A conflict leaves the checkout unchanged.

See `apps/core/src/lib/server/live/box.ts`, `desktop-box.ts`, `apps/desktop/src-tauri/src/project_box.rs` and `packages/platform/src/actions/git-windows-team.ts`.
