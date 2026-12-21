# Wait for live chat permissions

Decision (21 Dec 2026, @joshxpierce): A foreground chat can wait for each missing file access, file change or install setting before running the requested tool. Each button enables one setting across chats. Normal folder checks, file reviews, package approvals and work session permissions still apply. Plan, Make ideas, Private Mode and profiles without full text access cannot request these switches during a tool call.

A click can resume the waiting operation without sending the question again. Parallel tools share the decision. A decline ends the request for this turn. Unavailable tools can still offer a permission under a saved answer.

See `apps/core/src/lib/server/live/inline-access.ts` and `apps/core/test/live-chat.test.ts`.
