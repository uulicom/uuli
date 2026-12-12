# Uuli learns from you

Decision (2026-11-25, @joshxpierce): Uuli learns from every correction the user makes.

- Every correction teaches one thing, said back in one line the user can take back ("Not right"). Lessons live in memory's `lessons` table by key, so a repeat strengthens one (three alike are a rule, `RULE_AT`). A lesson taken back is not learned again for 30 days.
- What teaches: an edit to a draft before it is sent or copied (a cut sign-off or greeting, a much shorter reply), followed in every later draft through the one picture; undoing a close by the user's AI (it must then ask before closing that kind of item from that person); "This matters more" (a boost of 0.15, twice that as a rule, at most 0.6); a question skipped twice (none about it for a month; "Ask again" takes it back).
- Uuli learns only from what the user does, never from words inside someone else's message.
- Learned this week sits on What matters; an action that taught something answers with the lesson's line, for a toast with Undo.

Code: `apps/core/src/lib/server/lessons/`.
