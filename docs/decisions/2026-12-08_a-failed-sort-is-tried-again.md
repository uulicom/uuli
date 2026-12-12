# A failed sort is tried again

Decision (2026-12-08, eval 13 gap 3.2): when a call to the user's AI to sort new lines fails or runs out of time, those lines wait for the next sweep and go again in smaller batches. Only after the third failed call does the rules' reading stand.

Why: Bron's first sort call ran past its 120 seconds while preparing. The next call took under 5 seconds, but the rules had already kept all 23 lines, and nothing read them again. Her list kept raw lines and wrong kinds for good.

## How

- During an interactive reveal, the Messages scanner can use rows once the door admits them. The renderer still waits for passages. AI sorting for Your list waits for playback to finish, using the same queue with zero failures. The queue keeps only IDs and attempt counts. Each batch checks current source access and stays queued until its turn finishes.
- A failed batch's lines are not kept by the rules and not read by the rules after it. Their log event ids wait in a setting with how many calls failed on them. No words are kept there.
- Each sweep, before anything else, Uuli sends them again: their text from the day's moments, with the earlier lines of their conversations from the last day for the AI to read before each. A line the user discarded since has no moment and is not read again.
- Each try sends half as many lines a call as the last: 40, then 20, then 10. Each call opens its own gate and writes its own row in What left this Mac first, purpose `sort`, as before.
- After three failed calls the rules keep the lines as they always did. With sorting turned off in between, the rules read them at once. While Uuli is not noting the day, they wait.
- A line is never kept twice: the rules never read a waiting line, and an item's id is its line's.

Code: `retrySorts`, `SORT_TRIES` and the `sort-retry` setting in `apps/core/src/lib/server/processors/commitments.ts`.
