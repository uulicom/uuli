# Lines about one job make one item

Decision (2026-12-08, eval 14 gap 3.2): when the user's AI sorts many lines in one call, a later line can say it is about the job an earlier line in the same call brought. It then joins the item that line made, with the AI's title and date. The user's own line is never an ask.

Why: the first list build sorts up to 40 lines in one call, and the AI could point only at items already open. A maybe, a move or a chase that came in the same call as its ask made a second item. Eval 14 showed it on seven testers:

- the user's own "Aye probably, let me check" kept as a second ask beside the shift it answered;
- one chase kept twice, once from each chat it came up in;
- "the flight got moved" kept as a plan beside the pickup it moved;
- "Saturday night" in a yes lost to a Thursday the asker only mentioned;
- "I'll review it Friday" dropped, so the ask stayed undated and not taken on;
- "Call Uncle" for the landlord, since the sort call never said who a one to one was with;
- "Reply to Kat about wine" left after the user had said yes.

## How

- Lines go to the AI oldest first, bare yeses too. Each line may say `same_as`: the number of an earlier line in the same call that it is about. Only a line given before it, and sent no later, counts. A `new` with `same_as` is more about that job.
- The list reads the lines in the same order. It notes which item each line made or joined. A later line with `same_as` joins that item, as a line about an open item does (`apply`): a move moves it, a close closes it. The user's yes in the ask's own conversation still goes through `keep`, which takes the ask on.
- A yes that took an ask on takes the AI's title for the job, read again on the Mac (`checkedTitle`).
- The user's own line is never an ask or a problem report. What the sorter calls one is their answer to it, a promise. A bare yes is a promise whatever the sorter calls it.
- A promise of the user's the sorter dropped (keep false) still answers the open ask before it. Nothing else is kept from it.
- A date the sorter read for the job after a yes wins over the asker's. With no date from the sorter, the rules decide as before: a later date replaces the asker's, an earlier one is a step on the way.
- Each line's header names who a one to one is with, as the gate names that person ("one to one with contact 4"). The title comes back with the name the user knows.

No new setting or column.

Code: `keepCandidates` in `apps/core/src/lib/server/processors/commitments.ts`; `same_as`, `sameAs` and `withWhom` in `apps/core/src/lib/server/watch/sort.ts`; `keptKind` and `keep` in `apps/core/src/lib/server/watch/keepers.ts`. Tests: `apps/core/test/list-same-job.test.ts`.
