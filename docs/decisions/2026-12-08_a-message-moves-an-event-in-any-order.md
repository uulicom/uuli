# A message moves an event whichever is read first

Decision (2026-12-08, @joshxpierce, eval 13 fixes): each time the calendar is read, the messages of the last 14 days are read again for moves and call-offs, so a message read before the calendar still becomes a claim on its event. This adds to `2026-12-08_facts-hold-between-answers.md`.

Why: in eval 13 no persona had an event claim from a message. Messages are often read before the calendar: Marcus's list read the school's "Your conference has moved to Thursday at 3:30pm" 0.1 s before the calendar loaded, saw no events, and never read it again. His plan said the conference was Tuesday. Read again by hand, it binds to his conference at 0.82 and Hélène's message binds to Fatou's delivery at 0.71 (floor 0.55).

## How

- The calendar ahead processor (`processors/calendar-ahead.ts`), after it replaces `calendar_ahead`, calls `noticeMovedInKept` (`truth/moved.ts`) while the watcher collects, as the list does.
- `noticeMovedInKept` reads the messages and mails of the last `MOVED_REACH_DAYS` from memory's `passages` (the log's text is gone by then) and passes them to `noticeMovedEvents`.
- A message still makes at most one claim: one already kept (its `messages:` id in a claim's evidence) is skipped. Event titles are embedded once per read, not once per message.

## Not done now

- A message kept before passages existed, or with Messages off, is not read again.
