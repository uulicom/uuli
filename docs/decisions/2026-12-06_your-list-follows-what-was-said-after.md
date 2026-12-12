# Your list follows what was said after

Decision (2026-12-06, @joshxpierce, from the second blind run): a list item stays true to the conversation it came from.

- A maybe ("I'll try", "if I can") is kept as the user's answer, but the ask still waits on them, due as asked. Only a yes takes it on.
- "Will do" is a yes. When the asker later checks ("Did you ring them?") and the user says yes, the ask closes as done, and a date that yes names is a plan.
- Dates are read from the day the message was sent. A weekday said on that weekday is the next one. "Next Friday" is never later in the same week. "The 5th" is the next date with that number. "At the weekend" is by its Sunday.
- A one-off whose date ended over a week ago is not added, and an open one closes under "What's done", where the user can bring it back.
- A promise shows who it was to and the line it answered, read from the log, so one caught up from days before still has it.
- Get it ready reads the conversation and picks a shape: a reply, a plan, a checklist or a payment note. When the user already answered, it never writes a reply that says it again. Only a reply can be sent.
- A chat changes the list by the line's number: "Listed: done [n]", "remove [n]" or "change [n]", each shown under the user's line with Undo, and only on the item it names (`2026-12-06_a-chat-changes-only-the-item-it-names.md`).

Why: testers saw "You said yes" on an "I'll try", stale one-offs, wrong dates, promises with no context and drafts that repeated their own words. Code: `watch/extract.ts`, `watch/dates.ts`, `watch/keepers.ts`, `ready/index.ts`, `noted.ts`.
