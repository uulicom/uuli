# A chat keeps its thread, and answers one turn at a time

Decision (2026-11-27, @joshxpierce and @nickd-ai): a chat answers as one conversation. Each answer is written with the conversation before it, sent by size, and recall is asked the user's earlier lines beside the question, so "and why?" gets what the line before it named. Two messages sent back to back get one answer, never two written without seeing each other.

- **The conversation goes by size, not by a count of turns.** The newest turns within 3,000 characters, each cut at 1,500, and the newest answer whole up to 4,000 outside that, so "make it shorter" after a draft sends the whole draft (`HISTORY` in `apps/core/src/lib/server/ask.ts`). A turn Uuli could not answer is left out. The chat's gate judges every line again as it seals the request.
- **Recall is asked the thread.** The user's own lines in that window go to recall beside the question, newest first, each counting less the further back it is (`EARLIER_WEIGHT`). The chat's AI gives any days it needs as dates (`docs/decisions/2026-12-09_the-ai-asks-for-a-day-by-its-date.md`).
- **App time carries one line only.** It goes for the question, or for the line right before it when that line asked about apps, and then only as its summary (heading, coverage, totals, limits, By app), enough to check the earlier answer's numbers. Only lines that asked about apps, and the line right after each, set app time's period (`appThread` in `apptime/context.ts`).
- **What is sent while Uuli answers waits**, dimmed under the thinking line, with "Sends after this answer · Send now". When the answer lands, everything that waited is answered together as one turn.
- **Send now joins the answer being written.** Send now, or Command or Ctrl with Enter, stops the answer and asks again with all of it. The stopped call ends the AI app's process and its ledger row reads "No answer"; one stopped before it left sends nothing.
- **The server keeps the turns**, not the page, so leaving and coming back shows what is waiting and a reload loses nothing sent. A restart drops turns in flight; the lines sent stay.
- **Why.** A follow-up means little without the lines before it, and a fixed count of turns let one long draft push out the lines that asked for it.
- Code: `apps/core/src/lib/server/chats.ts`, `ask.ts`, `recall/index.ts`. Tests: `apps/core/test/chat-context.test.ts`, `apptime-chat.test.ts`.

## A turn that went wrong (2026-12-07)

Blind run of 7 Dec: two testers' chats showed "500 Internal Error" after a long first message, and stayed that way on every reload. The answer had been saved. The page threw while drawing it: the AI had written the same `Noted:` line twice, the line kept two notes under one id, and the page keys its Noted lines by id. The error was in the browser, so the server's log had nothing.

- **A turn is kept once.** The same words noted twice in one answer are one note that names every line either fixes. A line's notes are one per id, when kept and when read, so a line kept before this still opens; its Undo takes back all of it, the later change first. A promise note and a Listed line for one task in one answer make one list item: due the same day, and most of the fewer task words shared (by words here, inside one answer only; meaning alone could not tell one task from two on one day).
- **A turn that went wrong says so.** "That went wrong, try again. Your chat is kept.", then what it had already noted and put on the list, and that the answer was not done. Try again answers the same lines; what the first try kept is not kept again. A note the rules held back is said, never dropped quietly.
- **A chat always opens.** Each line is drawn inside its own boundary: one that cannot be drawn shows as plain text, and the rest of the chat shows as usual.
- **Every error leaves a trace.** An error a request throws is logged with its stack (`handleError`), and so is one the page hits (`hooks.client.ts`, `/api/page-error`). Only this Mac's own core hears it.
- Code: `apps/core/src/lib/server/chats.ts` (`wentWrong`, `tryAgain`), `noted.ts` (`readNoted`, `oneNotePerId`, `sameInTurn`). Tests: `apps/core/test/turn-kept-once.test.ts`.
