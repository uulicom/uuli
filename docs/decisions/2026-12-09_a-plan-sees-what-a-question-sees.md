# A plan sees what a question sees

Decision (2026-12-09, @joshxpierce, round 2b Shape G as reshaped by round 2c): no code reads how a message opens to decide how much its AI sees, and a list item carries the other side's newest words on it. A plan, an order or a greeting gets the same background as a question.

What always holds:

1. **Every chat message gets the full budget.** `ask.ts` gives recall `RECALL_BUDGET.chat` for every message. There is no first-word test and no question head with a floor choosing the budget. The system text already says to use what Uuli knows without reciting it, and the chat check runs on every answer that is not a draft.
2. **An item carries the other side's newest message on it, once.** The newest of an item's evidence messages the user did not write, at or before now, is found by the evidence ids the watcher stored (`theirNewest` in `truth/sheet.ts`), never by its words. It ends the item's line, in a slot the gate fences and judges as it leaves: on its Coming up line when the item has one (`sheetItemLine`), else on its list line (`withTheirNewest` in `recall/index.ts`). A message an item line carries is not said again under Coming up, in the day asked about or as a passage, and a list line adds none whose exact words the prompt already holds fenced. Nothing new leaves for an item whose line would not go: it is one line an item, inside the list's budget, and only where the exit lets others' words out.
3. **Get it ready reads the fact sheet up to the item's due.** The window runs from today to the end of the day after the item's due, two weeks at most either side of today, never less than today and the day ahead (`toDue`). The item's person's other open items come too, wherever their due falls, and the events those items are on in the next two weeks, all by id (`factSheet`'s `person`).
4. **A change can answer with the item as it now stands.** `itemLineNow` in `recall/sheet-lines.ts` gives one item's line read fresh by id, their newest words included, through the gate, for `change_item` and `move_event` to answer the AI with.

Why: in eval 16, 62 of 67 chat prompts for a message that did not open like a question cut the list, because a first-word test gave them a fifth of the background. A list item hid the message it came from, so a plan never saw "between 8 and 12" unless the question named the sender. Get it ready read one day either side of the item, so a review three days later was missing from a reply.

Amends `2026-12-09_every-answer-reads-one-fact-sheet.md` (who reads it: Get it ready's window).

Code: `apps/core/src/lib/server/ask.ts`, `truth/sheet.ts` (`theirNewest`, `toDue`, `sheetItem`, `person`), `recall/sheet-lines.ts` (`theirNewestPart`, `itemLineNow`), `recall/index.ts` (`withTheirNewest`), `ready/index.ts` (`sheetFor`). Tests: `apps/core/test/item-their-words.property.test.ts`, `ready.test.ts`.
