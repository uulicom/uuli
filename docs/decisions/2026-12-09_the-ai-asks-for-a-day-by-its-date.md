# The AI asks for a day by its date

Decision (2026-12-09, @joshxpierce, round 2 durable fixes, DR): no code reads a chat message to work out which day, which period or which layout it means. The chat's AI is told today's date, and asks Uuli for a day or for app time with typed ISO days. Uuli checks the days and reads exactly those.

What holds:

1. **Two read tools take typed days.** `read_day({ from, to?, from_hour?, to_hour?, about? })` reads the days gone by and today as Uuli noted them, at most 7 days at a time, hours only for one day. `app_time({ from?, to?, weekdays?, by_month?, everything?, app? })` reads app time for whole days, stopping at now; with no days it gives a typical day. A value that is not a day, a day ahead, or a span too long is refused with one plain sentence, never guessed at.
2. **They leave as every live read does.** Each opens the gate `live:read_day` or `live:app_time` with the chat's `ASKED` policy (other people's words fenced, no calendar titles), is counted in the ledger before it leaves, and is sealed like any read. They are the one named exception to "nothing more leaves": what they send is what a chat could already be given, now only when its AI asks.
3. **The chat is always given today and the days ahead.** An AI with no read tools also gets the people sheet and recall; one with them gets the core and a map (`2026-12-09_a-chat-gets-the-question-a-map-and-the-tools.md`). Nothing is chosen by the words of the message.
4. **The AI picks the layout.** The system text carries one block, `LAYOUT_RULE` in `shapes.ts`, that names each layout and when it fits. The choice rule (name what each option clashes with, the choice is theirs) is part of it.
5. **Gone:** `pastDaysFrom`, `periodOf`, `chatPeriod`, `dayAsked`, `asksAboutApps`, `asksAboutTime`, `PEOPLE_WORDS`, `chapterLines`, `shares`, `weighsChoice`, `needsUnseen`, `asksToFind`, `rolesNamedIn`, `shapeOf` and its fallbacks, with every word list they read.

Why: each reader was a word list that missed the next way of saying it, in any language but English and in every blind test. The AI already reads the message. Code only checks that the days it typed are real days and reads those.

Replaces `2026-12-08_a-plan-only-when-asked-for.md`. Amends `2026-11-27_a-chat-keeps-its-thread.md` (the thread no longer sets a period: the AI types it).

Code: `apps/core/src/lib/server/live/read-day-tool.ts`, `recall/past.ts` (`pastDaysBetween`), `apptime/period.ts` (`periodBetween`, `lastWeek`), `shapes.ts` (`LAYOUT_RULE`). Tests: `apps/core/test/read-day-tool.property.test.ts`, `past-day.test.ts`, `apptime-chat.test.ts`.
