Decision (2026-12-28, owner): When a team edits an earlier integration in its shared working copy, the next parallel group can start from those verified edits. Preserve the original integration snapshot.

Trace the shared copy through explicit dependencies. Advance its starting version only after a successful step, while that checkout is still assigned to the worker and before another step has claimed a copy. Every difference must match the worker’s recorded writes. The next step still checks the actual files, project, access and any separate file approvals.

Older runs may already be waiting on the earlier version. Reconstruct the exact changes from local history without writing to the checkout. Offer one comparison for the affected group in Team chat. Only the person’s approval of that version can queue those steps together. Never refresh a copy another worker already started using. If verification fails, leave the run paused with access to the work and a way to stop.

Code in `apps/core/src/lib/server/workflows/continuation.ts` and `recovery.ts`.
