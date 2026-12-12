# A correction finds what it means

Decision (2026-12-08, @joshxpierce, eval 13 fixes): a correction binds to the thing it is about by meaning when the answer named several, offers the user's own earlier notes as things it may fix, stops every week of a repeating event when the user says it stopped, keeps a said day by the calendar day, and asks "Still right?" about open list items built on what was corrected.

Why: in eval 13, five testers saw a correction leave things standing. "That's wrong" on an answer that cited several things always asked, offering the first three in cite order, so the one meant could be missing. An earlier note of the user's was never offered, so a note could not fix one. "Maya quit her swim" set only the next Saturday. Priya's "futsal tonight" at 3:37 AM became Wednesday, and the correction became "Wed 2 Dec, Thursday 3 Dec". Theo's "Meet Jess at the Lido" stayed on his list after "Jess doesn't swim".

- "That's wrong" on a chat answer that cited one thing binds it; with several, "Did you mean" asks which, and the pick binds. Meaning never binds alone (`2026-12-09_a-match-is-an-id-the-ai-named.md`).
- "Did you mean" may offer the user's own earlier lines, never a line they only marked not right.
- `[fixes 7 stopped]` on a repeating event sets `event.on` false on its series, so every occurrence is off; on a single event, that one; on a list item, dismissed. The calendar itself is not changed.
- A told line dates "today", "tonight" and "tomorrow" by the calendar day it was said on, as the chat's prompt does (`2026-12-08_tonight-is-dated-on-the-mac.md`), and leaves a line that already names its day as it is (`datedWords`).
- "Still right?" also offers open list items near the user's words at `STILL_ON_LIST_FLOOR` (0.68; Theo's words scored 0.76 against "Meet Jess at the Lido", other items 0.40 to 0.58), at most two, after "Not right?" or a chat note that fixes something. Yes keeps the item open, No takes it off the list, each the user's `item.status` claim with Undo (`stillOnList`).

Code: `apps/core/src/lib/server/corrections.ts`, `truth/candidates.ts`, `truth/bind.ts`, `truth/fix-tags.ts`, `keep-told.ts`, `routes/api/truth/+server.ts`, `lib/truth/StillRightChip.svelte`. Tests: `apps/core/test/truth-bind.test.ts`, `picker-purpose.test.ts`, `correction-retires.test.ts`.
