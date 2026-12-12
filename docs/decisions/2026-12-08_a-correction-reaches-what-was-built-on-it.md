Decision (2026-12-08, @joshxpierce, after eval 14, gap 3.4): a correction reaches what was built on the old fact, by what each thing was formed from, not only by the lines the chat's AI tagged.

Why: in eval 14 reach depended only on the AI's `[fixes n]` tags. Bron said the van is a Transit, and "Take Hiace in for service" stayed on her list. Ray said Dennis is back, and two lines in Memory still said he was on the scales because Dennis was away. Noor said she stopped parkrun, and the Topic stayed, since a topic first seen already over had no claim to bind to. Marcus changed his mornings line, and a saved plan kept warning "keep your mornings free". Jodie ticked one sentence of a line as wrong, and Memory dropped the whole line.

What changes:

1. A line fixed in part shows the sentences the user kept, as Uuli's, bound to the kept claim (`nodes-now.ts`). Their own words show under What you told Uuli.
2. A finding keeps the events it was formed from when its writer gives them (`Finding.evidence`, the claim's `evidence`), widened when a later run forms it again. The reveal's lines already name their people by id (`about`), which is what reaches list items today; passing each pack line's message ids is left for later, since a passage keeps a hashed item id, not the message id a list item keeps.
3. "Still right?" after a correction asks about list items built on it: items with the same person, or made from an event the corrected line was formed from, by id only, never by meaning (`2026-12-09_a-match-is-an-id-the-ai-named.md`). Uuli's claims formed from the same events count as sharing an id.
4. A note the moment model read as a correction that named no line asks "Still right?" about Uuli's own lines near it in meaning, with no id shared, at `STILL_BY_MEANING_FLOOR` (0.56). It changes nothing by itself: the user answers each chip.
5. A topic first seen already over is formed and ended at once, so a correction that names it binds (`claimByHandle` with `ended`).
6. The chat's AI may give a list item new words with a tag: `[fixes 4 title Take the Transit in for its service]`. The item's title and an `item.summary` claim of the user's change, through the door, with Undo.
7. Get it ready keeps the claims its prompt said (`ready.rests_on`, a new column). A draft is out of date once one of them no longer stands.

What holds: nothing here reads words to decide what a correction is about. Ids, events and the AI's own tags bind; meaning only proposes a question the user answers.

Code: `apps/core/src/lib/server/nodes-now.ts`, `truth/findings.ts`, `truth/bind.ts` (`stillRightFor`, `itemsBuiltOn`, `nearInMeaning`, `slotOfTag`), `truth/fix-tags.ts`, `noted.ts` (`changeItem`, `unnote`), `ask.ts` (`offerNear`), `ready/index.ts`, `told.ts`, `packages/memory/src/schema.ts`. Tests: `apps/core/test/reach-derived.test.ts`, `correction-everywhere.test.ts`, `corrections-fix.test.ts`, `findings.test.ts`, `ready.test.ts`, `truth-bind.test.ts`.
