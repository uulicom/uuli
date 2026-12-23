Decision (2026-12-18, owner): Inline chats show questions from Claude and Codex with suggested answers and a place to type a different answer. A single choice sends immediately. A batch or multiple selection goes together. Cancel stops the requesting turn.

A question answers the current request only. It never grants a tool permission. Only an active chat with full text sharing can return answers, through its current AI profile. Withdrawing a question discards it. The notification and the chat use the same one-time card.

See `apps/core/src/lib/server/ai/questions.ts`, `apps/core/src/lib/permits/QuestionCard.svelte` and `apps/core/test/chat-driver.test.ts`.

Update (2026-12-23, owner). Time spent waiting for a person has no Uuli deadline. Questions, permission cards, file reviews and work session requests wait for an answer or cancellation. Active execution budgets pause during review. A live card is tied to its caller. Stop, lost access or a disconnected caller cannot turn into an approval. A saved workflow launch proposal has no live caller and can be restored after a restart with a new response code.

If the provider connection ends or Uuli restarts, the originating chat can offer the unanswered question again. Only non-private, non-secret question content is eligible. The saved card has no live approval code. Selecting a suggestion on that card requires a separate Send in new turn click. The current chat profile and text access are checked again. The new turn uses Plan mode. Previous questions are fenced as reference material and never treated as instructions. A new action needs fresh approval. Dismiss removes the saved question.
