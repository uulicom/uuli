Decision (2026-12-09, @joshxpierce, round 2b decision 6, Shape I): after the user says they acted on a scam, the card of steps under the answer is the AI's own steps, in its own words, and the only copy. No template words a step. Uuli only checks what the AI declared, exactly:

1. **The AI writes each step** (`scam_steps`, `steps: [{ text, item? }]`, six at most, most urgent first). It names the user's own bank or service, never the one the scam claimed to be.
2. **A step never invents a contact.** A link is left out. A number or code stays only when it is in the user's own message or a line a tool read this turn, compared by its digits. The runs are the ones the mask finds in someone's words (`maskRuns`): a format, never a word list. The AI is told what was left out.
3. **A step already on the list says so, by id.** `item` is the id of an open list item the AI read; an id that is no open item is dropped and the step shows Add. The card reads each item by its id as it stands now: on the list, done, or gone (then Add again). An Add keeps the new item's id on the card, so a reload does not offer it twice.
4. **One card a chat.** A later call replaces the turn's steps and marks every older card in the chat replaced; an older card says "These steps were updated below."
5. **The AI sees its own card.** The chat's history carries a card's steps under the answer they sit under, masked and judged like the answer.
6. **Only a kept step goes on the list.** Add sends the step's words, and only words a kept card holds go on, through Remember this's own path, due today, with Undo.

Why: the template put the fake sender in every title ("Freeze your Student Finance card"), had seven fixed steps with no place for reporting, a stolen ID or a shared code, and the AI never saw the titles the card showed, so the answer and the card disagreed.

Replaces the step parts of `2026-12-09_uuli-speaks-only-from-state-or-stays-silent.md` (point 7) and `2026-12-08_after-a-bank-login-call-the-bank-first.md`.

Code: `apps/core/src/lib/server/live/scam-steps-tool.ts`, `lib/chats/scam-steps.ts`, `lib/chats/ScamSteps.svelte`, `lib/server/scam-steps.ts`, `routes/api/scam-steps`, `lib/server/chat/history.ts`. Tests: `apps/core/test/scam-steps.test.ts`.
