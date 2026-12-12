# A later line from them asks before it clears

Decision (2026-12-06, from the fourth blind run, under @joshxpierce's ruling in `2026-12-06_a-later-message-settles-only-its-own-item.md`): what the other person says after an item can finish it only when it is theirs to finish. Otherwise Uuli asks.

- **The asker finishes their own ask.** "Paid you back the 300" or "never mind", naming the ask by a word or a number, closes it as done, with their line in its history.
- **Anything else from them only asks "Looks done. Clear it?"** A thanks an hour or more after the user took on their latest item with that person ("Thank you!! Owe you a wine"), or a line naming the item by three of its words ("Cloudy Bay came in third, you owe me 12.50"). A question or a reminder asks nothing. The question shows on the card on Your list and on Home, in place of Slipping. Yes clears it; Not yet keeps it, and that line never asks again.
- **One entry per thing.** A change from the person who made a plan ("Venue moved to Sintra, same date") is news about that plan, marked to check with their line, never a second plan. Scams from one sender are one warning.
- **A Slack channel alert that asks one "you" and calls no one is the user's.** Slack showed it to them. "You two", "someone" or a name keep it someone else's. This narrows the gate of `2026-11-25_your-list-keeps-what-is-for-you.md`.
- **Chats and the list read one day.** After midnight the AI is told the calendar's date, as the list reads it (`2026-12-06_every-date-you-read-is-the-calendars.md`).
- **A typed when is read.** The due picker reads "Saturday 7am" as the Add box does; Enter sets it.
- **Never "on your calendar" when the calendar says another time.** The time the user told Uuli stands and both are shown; with nothing told, Uuli asks which is right.
- **A promise says what it answered**, read from the log even when caught up from days before.
- **Add to Calendar says what happened** under the row, and stays said.

Why: testers saw kept promises stay open, a Slack ask missing from the list, two cards for one wedding and two for one scammer, "tomorrow" read a day late after midnight, a typed date ignored, "on your calendar" over a time the calendar did not have, promises shown as "Course I will" alone, and a calendar button that seemed to do nothing. Code: `watch/keepers.ts` (`noticeDone`, `changedPlans`, `refresh`), `watch/extract.ts` (`asksYou`), `today.ts`, `lib/keepers/LooksDone.svelte`, `DuePicker.svelte`.
