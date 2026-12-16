# Give a working chat time to finish

Decision (2026-12-16, @joshxpierce). Every interactive chat, including a file edit or a turn in a work session, has a startup deadline until the AI accepts the turn or starts work. Then it can keep going while it makes progress. After 15 minutes without any output or tool activity, Uuli stops waiting. Pings, repeated starts and retry notices do not count. A web lookup gets two minutes inside a 125 second tool limit. A working turn has no total time limit. This does not extend the user’s permission to work in a folder. Command timeouts, tool and change budgets, approval windows and background deadlines still apply.

A fixed deadline can cut off a working answer while a tool is still returning. The idle interval leaves room for quiet reasoning and is a starting point to review against timing diagnostics. A local timeout alone says nothing about sign-in. Stop answering cancels just the selected turn. Uuli leaves completed changes in place and never replays the stopped request on its own.

See `apps/core/src/lib/server/ai/turn-time.ts` and `apps/core/src/lib/server/chats.ts`.
