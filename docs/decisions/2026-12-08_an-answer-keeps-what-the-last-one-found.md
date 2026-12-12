Decision (2026-12-08, @joshxpierce, after eval 14 gap 3.1): an answer never rewrites a right sentence, keeps what the last answer rested on, and dates every fact by its own day.

Why: eight testers saw answers contradict themselves or what Uuli had just done. Marcus's "Your calendar has none Thursday night" became Wednesday; Callum's "I'd tell her no tonight" under Thursday became "Thursday night"; a night shift that started Wednesday was listed under Thursday; the message one answer cited was cut from the next, and Uuli said it could not find it; two contacts named Dana Iyer meant "Dana" found neither; and a list item a rule held from the AI was added while the answer said it could not add it.

What holds:

1. (Since `2026-12-09_uuli-speaks-only-from-state-or-stays-silent.md` nothing is put right in place: a wrong day is a finding the AI repairs.) Tier 1 put a day right in place only when the sentence stated the line it cited (a word of its own in that line, and no "none", "no" or "not"), and never in Uuli's own advice ("I'd tell her no tonight") or a question. Any other sentence whose day disagrees is left as written and read by tier 2 with its lines (`doubtsIn`'s `days`).
2. An event is dated by its own start, and one that runs past midnight says "until 7 AM the next day".
3. The working set (what the last answer cited) has a budget of its own (`WORKING_BUDGET`), and a line it repeats is taken off only after both are packed.
4. A person met twice under one full name is still named by their first name, and every node with that name is walked.
5. A write tool reports success from what it changed, never from what passed the gate: a change whose line a rule held says "Done" to the AI.

Code: `apps/core/src/lib/server/answer-check.ts`, `answer-review.ts`, `recall/truth-lines.ts`, `recall/index.ts`, `recall/budget.ts`, `live/server.ts`.
