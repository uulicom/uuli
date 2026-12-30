Decision (2026-12-23, owner): At launch the user can approve routine file edits and sandboxed checks for workers in isolated worktrees. A proposed permission has no effect until the user reviews the selection and launches the work.

Keep the decision with the run so each stage can show what the user approved. Apply it only while the worker has the matching active session. Check the checkout and branch again on use. Keep the grant generation, revocations, pending reviews, workers and parent wakeups for the lifetime of the running Core process, including Dev module reloads. Private Mode, cancellation and a process restart invalidate live grants. Keep the saved modes and renew access once for the team after a restart.

Run limited, individually approved checks read-only and offline. For Auto worktrees see `2026-12-29_worker-build-output.md` and `2026-12-29_team-dependency-setup.md`. Require a live decision for other commands where supported. Keep the existing restrictions on secrets, deletes, external tools, commits and pushes. Use the same managed tools for each provider so a native command cannot claim the permissions of a sandboxed check.

Code in `apps/core/src/lib/server/live/worker-grants.ts` and `apps/core/src/lib/server/workflows`.
