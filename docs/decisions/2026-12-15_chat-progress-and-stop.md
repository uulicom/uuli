# Give a working chat time to finish

Decision (2026-12-21, @joshxpierce): Interactive chat turns continue until completion, disconnection, revocation or Stop. Measure startup and inactivity and show when Uuli is waiting. Independent background work retains its own deadlines.

A quiet build or a long reasoning step can still be making progress. Stop answering cancels just the selected turn. Uuli leaves completed changes in place and never replays the stopped request on its own.

See `apps/core/src/lib/server/ai/turn-time.ts` and `apps/core/src/lib/server/chats.ts`.
