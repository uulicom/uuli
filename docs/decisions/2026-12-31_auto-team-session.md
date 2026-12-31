Decision (2026-12-31, Uuli): A parent in an isolated Auto developer session may delegate work under the same login and project. Keep the team bound to that session across callbacks. End its inherited access on revocation, session loss or a change in scope. Keep the existing team limits. New accounts, earlier attachments and other projects still require review.

The parent can assign routine steps without waiting for another confirmation. Workers never inherit publication rights or native execution.

Code: `apps/core/src/lib/server/workflows/tools.ts` and `live/worker-grants.ts`.
