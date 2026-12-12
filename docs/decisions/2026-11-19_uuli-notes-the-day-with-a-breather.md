# Uuli notes the day, keeps what matters, and takes a breather on request

Decision (2026-11-19, @joshxpierce): while "Note my day" is on, a watcher in the core reads new messages, chat alerts, pages, changed files in the picked folders, the app in front and the calendar every two minutes, into `moments` (the day's replay) and `keepers` (asks, promises, problem reports, plans, scams, things to remember). Off by default.

- A breather pauses all reading for 30 minutes, an hour, three hours or until resumed; on resume the cursors jump to now, so the gap is never read later.
- Stored on the Mac with only the user's own never-store rules and the secrets guard applied. The built-in categories decide what reaches the AI, not what the user's own day keeps: dropping "my wife says" messages would defeat the feature.
- Sorting by the user's AI is a separate switch, off by default: only the flagged lines and the two before each go, never lines in a topic kept from the AI. Without it, the rules' reading stands.
- Dates stay true: one fact per thing (subject key plus conversation), change words reopen a plan, the calendar confirms and moves it, check-ins 30 and 7 days before a date only heard once, past plans retire. The full list and why: `2026-11-19_dates-uuli-keeps-stay-true.md`.
- Everything is discardable: a line, an hour, a keeper. Chats ask with the day and the list as context, guarded the same way.
