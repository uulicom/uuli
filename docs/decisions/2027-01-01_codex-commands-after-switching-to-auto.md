Decision (2027-01-01, @joshxpierce): When a running Codex chat moves from Ask to Auto, ordinary commands in the approved checkout use Uuli's sandboxed command tool. It checks the current session and profile each time. Switching back removes the shortcut.

Accepting a native approval can take a command outside the read-only sandbox. For a fresh ordinary request, decline that escalation and direct Codex to the sandbox without copying or executing the command. Keep existing cards, sandbox retries and requests for additional access under review.

See apps/core/src/lib/server/ai/provider-review.ts and apps/core/src/lib/server/live/writes.ts.
