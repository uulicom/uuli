Decision (2026-12-18, @joshxpierce): A user can ask a chat to start separate chats for one item, a selection or a list. A single review shows the briefs, destination and opening request. Only selected chats start. Each runs independently with the source chat’s AI, folder and title privacy.

The brief goes into the new chat as an AI answer, subject to the usual sharing rules. The user approves the fixed opening request. The new chat gets no copy of the conversation, attachments or session permissions. Its first turn cannot start more chats.

An approved batch can start a separate Git worktree per item. Commands and automatic saves are separate choices. Setup failure leaves the affected chat stopped. Uuli never falls back to working in the original checkout.

See `apps/core/src/lib/server/live/start-chats.ts` and `apps/core/test/chat-handoff.test.ts`.
