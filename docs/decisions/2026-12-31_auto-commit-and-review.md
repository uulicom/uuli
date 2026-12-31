Decision (2026-12-31, Uuli): On Mac, the parent in an isolated Auto checkout can commit the chat’s journaled changes locally. Keep review for excluded paths, unverified outputs and broader changes. Recheck the session, profile, branch and mode at commit time.

A managed GitHub review opened from an explicit Auto request can continue on the same request line in the same session. Keep the original action and deadline. Verify the account, base, branch, published head and new commit chain. A refusal ends this continuation. A worker report or another request cannot authorize publication.

Code: `apps/core/src/lib/server/live/{writes,pull-request,pull-watch}.ts`.
