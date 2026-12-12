# The list and the calendar always fit

Decision (2026-12-06, @joshxpierce: "This information needs to be available or this system doesn't work"): every chat question carries the whole open list and a day ahead's calendar in a budget of their own, beside the rest, never competing with beliefs or the nearest memory. A cut from a sample of many (beliefs, the nearest memory, topics, ranked lists) is not named as left out; only a cut from a record the question asked for (the list, the day, the calendar, app time, coming up) is. Uuli's own earlier answers in a chat are not sources, and a follow-up keeps the passages the line before found. The chat's system text says what Uuli reads by the user's switches and what the AI cannot do.

Why: in the second blind test, week plans left out promises and calendar events Uuli held, answers said Uuli "ran out of room" or "could not include all of its memory", a follow-up denied a message the answer before had quoted, and chats said they could not see the phone though Uuli reads its messages.

Code: `apps/core/src/lib/server/recall/index.ts` (`listBudget`, `SAMPLED`, `inTurn`), `recall/budget.ts`, `ask.ts`, `answer-rules.ts` (`sourcesRule`).
