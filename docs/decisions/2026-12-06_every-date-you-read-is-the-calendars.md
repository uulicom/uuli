# Every date you read is the calendar's

Decision (2026-12-06, @joshxpierce, from the fifth blind run): every date and day word a person reads is the real calendar date, even after midnight. That covers Home's date, "today", "tomorrow", "tonight", due labels and groups, Due soon, "Ask me tomorrow", and the day words in a chat and on the list. The 4 AM line (`DAY_START_HOUR`) stays only where it groups things: Your day's notes, "Up late", the day a clash or a moment belongs to, and protected time.

- **One day for chat, list and plan.** `readDay`, `dueBucket` and `dueWords` count calendar days, and an all-day due ends at its midnight. Recall's windows count calendar days from midnight. The chat's prompt opens with the calendar's date.
- **Code works out weekdays, never the AI.** A chat, the panel, Change and the sorter get the coming days with their weekdays (`daysAhead`): five weeks day by day, then four weeks by their Monday and Sunday. The date line says it overrides any other date the AI was given, such as its own tool's.
- **A full date beats a bare day word.** "Pick my first parkrun Saturday on Friday 1 January" is due 1 January. A day said after "instead of" or "rather than" is the one given up.
- **A promise with no date takes the date of the plan it answers.** "I'll be there" after "the dinner is Saturday at 6" is due Saturday at 6.
- **"My day" asked after midnight** reads the day Your day shows, which still holds the small hours.

Why: testers up between 3 and 4 AM saw Home show yesterday's date, "Due tomorrow" on an item due that day, Friday's items under Can wait, and chat count "tomorrow" from the day before. The AI also got weekdays wrong when it counted them itself. Code: `packages/contract/src/day.ts`, `apps/core/src/lib/server/today.ts`, `watch/dates.ts`, `watch/keepers.ts`, `order/rank.ts`.
