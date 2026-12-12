# Your list says what state each thing is in

Decision (2026-12-08, @joshxpierce, eval 11 gaps 3.3, 3.15, 3.16 and 3.21): an item on Your list is in one of five states that match life: mine, waiting on them, done, dropped, or passed. Dates ahead is the same list, never a second copy. A yes to Uuli's own question closes the item it asked about. An item and its calendar event stay linked, and when they disagree the list says so with a Fix. Anything the user added says "You added this".

Why: in eval 11, Fatou told a chat "I'm waiting on him" and Greg's item stayed in Waiting on you. Ray answered "Yes Tibbles is done" to Uuli's own question and the item stayed. Ray moved Karen's tea to the 19th and the calendar kept the 12th with nothing said. Fatou's own adds read "Ibou asked". Theo's last-week swap stayed Slipping.

## The states

1. **Mine**: open, the user's to do or to answer.
2. **Waiting on them**: the user did their part and waits on someone (`keepers.waiting_on`, who; '' for no one named). Its own section on Your list, set apart from the work, never Slipping. Set by "Waiting on them" on a card, a chat's `change_item` with the holder "them", or the one path's `waiting` op. "Mine again" (or "yours again" in a chat) puts it back with what the user is on.
3. **Done** and 4. **Dropped**: as before.
4. **Passed**: a one-off (ask, promise, problem report, remember) whose day has ended. The day after, Uuli asks once: "Its date passed (date). Is it done?", with "Yes, it's done" and "Still to do". A week on, unanswered, it leaves the open list as passed, under What's done. It was "dismissed" before, which read as the user's own No. A past plan still goes quietly: it happened.

## Closing by answer

When Uuli's last answer in a chat asked whether one item is done ("Is that done now?") and the user's next line opens with a yes or says it is done, the item closes with a card and Undo under their line. The item is the one the answer cited that shares the most words with the question and the yes, and only when one does. This runs on the Mac before the AI is asked, so the answer sees it closed, and a draft asked for in the same line does not stop it: the yes is said to Uuli.

## You added this

An item the user put on the list (the Add box, a chat's `add_item`, a picked line) says "You added this", with "for <name>" when it names who it is for. Never "<name> asked".

## Dates ahead and the calendar

- Dates ahead shows its plans and every other open item with a date ahead, placed by date, each a line that goes to the item where it lives.
- An item keeps its calendar event's own id (`keepers.event_ref`), set when the watcher pairs a plan with an event and when Add to Calendar makes one.
- When the item and the event disagree, the row says "Your calendar still says ..." with a Fix for each side: "Use <date>" moves the item; "Fix the calendar" moves the event, with Undo, only with "Change your calendar when you ask" on and never an event someone else organised.
- A chat's `change_item` with a new due on a linked item moves its event too, with its own card and Undo, because the user's own words asked for the move. With the switch off, the AI is told the event did not move and why, to say plainly.

## Not done now

- Waiting on them from a typed Change… or a message line goes through the one path (`watch/path.ts`), which sets the column; its rules reader can use `waitingSaid`.
- An item with no link finds no event to disagree with: only items paired or added after this change are linked.

Schema: two columns, `keepers.waiting_on` and `keepers.event_ref`. No new setting.
