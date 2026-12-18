Decision (2026-12-18, owner): Inline chats show questions from Claude and Codex with suggested answers and a place to type a different answer. A single choice sends immediately. A batch or multiple selection goes together. Cancel stops the requesting turn.

A question answers the current request only. It never grants a tool permission. Only an active chat with full text sharing can return answers, through its current AI profile. Withdrawing a question discards it. The notification and the chat use the same one-time card.

See `apps/core/src/lib/server/ai/questions.ts`, `apps/core/src/lib/permits/QuestionCard.svelte` and `apps/core/test/chat-driver.test.ts`.
