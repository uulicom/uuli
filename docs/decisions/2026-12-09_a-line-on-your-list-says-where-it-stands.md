# A line that is a list item's evidence says where the item stands

Decision (2026-12-09, @joshxpierce, the round 2 plan part two, Shape P): a message the reveal reads that is a list item's evidence carries the item's state and day in its head, read from the one state (`stateOf`, `sectionOf`). A line marked open is never said as done. A finding that rests only on open items is kept and shown as open, never dropped.

Why: the reveal read a promise as a bare quote, with no state and no day. "I'll draft it tonight" was said as done, and a weekday was read against a message more than a week old.

What holds:

1. **One aside a line, from the one state.** A message that is evidence for a list item says, in its head, "their list [L1]: open, they said they would, due Thu 10 Dec, 2 days ahead", or "their list [L2]: done 3 Dec". The list is read as it stands, through the truth layer (`listRows`). Open items are worded by `sectionLead`, as every prompt words an item. The distance in days is worked out in code from the run's clock, never by the AI. A message that is evidence for two items says the open one, else the one changed last.
2. **No new line leaves.** The lines sent are the same as before; only their heads gain a few words about the user's own list. Names stay out of the aside.
3. **An item is cited by id.** Each item gets an `L` tag, so a finding that rests on it is about `item:<id>`.
4. **The prompt names the aside.** "Never claim what they have not done" became "A line their list marks open is not done: say it as open, with its day." The reveal's system text did not grow.
5. **A finding on open items is kept as open.** A truth whose tags, besides the people it names, are all items still open is marked `open` in code. Memory lists it under "Still open", apart from what Uuli worked out.
6. **A belief whose item moved is written again (@joshxpierce, decision 8 of the plan's part two).** At the end of each run, a belief of the reveal that the run did not write again, and that is about an item which changed after the belief was said or whose due day passed since, is queued. Code reads only ids, the item's state and its history's times. One AI call a run at most, through the writer's gate, its ledger row first. Each line is the belief with its items' asides and a Today line, never an item's title. The new belief is a claim of the same writer under the same handle, the old one retired, in one action with Undo. Nothing is sent about a belief a never-say rule covers. Built text that cited the old belief is rebuilt from the new one. A Mirror insight is left to the next look: its look shows its own claim, so retiring that claim would hide it.

Code: `apps/core/src/lib/server/passages/item-aside.ts`, `reveal/packs.ts`, `reveal/write.ts` (`checkClaims`), `apps/core/src/lib/memory/still-open.ts`, `truth/rebuild.ts` (`queueMovedBeliefs`, `rewriteMoved`), `pipeline.ts`; tests `apps/core/test/reveal-item-asides.test.ts`, `apps/core/test/belief-moved.test.ts`.
