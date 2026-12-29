Decision (2026-12-28, owner): A person launching a team with isolated Developer Mode can approve ordinary edits and offline sandbox commands for all Auto steps at launch. Show those choices on the proposal and let the person narrow them. Keep review pauses and the approved checks for other workers. The planner cannot grant these permissions.

For eligible Auto steps in an isolated Developer Mode workflow, default the starter package checkbox on under Access and files. Keep the person's choice for that proposal. Approval covers a new private, dependency-free ESM package.json at the root with a test script of `node --test` and optionally a dev script of `node scripts/dev.mjs`. Only the name and version can vary. Apply that reviewed template in the Auto worker and when combining its sealed input. Existing manifests, other scripts and dependencies still need review.

This avoids repeated prompts and tests against missing files. Keep the checkout read-only during delegated commands. Keep existing reviews for downloads, external access, commits and sensitive files. The grants expire with the worker turn and follow the revocation rules in `2026-12-23_worker-permissions-at-launch.md`.

Code in `apps/core/src/lib/server/live/worker-grants.ts` and `apps/core/src/lib/server/workflows`.
