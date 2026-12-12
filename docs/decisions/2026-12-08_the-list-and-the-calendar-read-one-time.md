# The list and the calendar read one time

Decision (2026-12-08, eval 14 gap 3.5): Your list pairs with each calendar event where it stands, a move a message or the user's word settled in counted. "Your calendar still says" compares the item with the calendar's own entry and names who moved it, and its Fix moves the calendar to the time that stands. After an event is added or moved, the items it now is are linked and on your calendar. After a Yes moves an event, an item that may be about it gets a "Move this too?" card.

Why: Arjun's caterer tasting was Sat 12 Dec on the calendar; a message moved it to Sun 13 Dec. The list kept Saturday from the raw calendar, while the row read the settled Sunday and said "Your calendar still says 13 Dec", so "Fix the calendar" would have moved the event to the old Saturday. Callum's CW2 and Bron's van service still said "heard once, Add to Calendar" after a chat moved the event to their time: a link was made only for plans, only within 1.5 days of the raw start, and only by a shared word. Noor's climb moved to 3 PM on a Yes, and "Bring Ollie the chalk bag" stayed at 2 PM: after a Yes no AI reads the notes that name such an item.

## One time for both

- The watcher's `refresh` pairs plans with the calendar as it stands (`calendarAsItStands`, `calendarForList` in `truth/linked-event.ts`, read through `truth/now.ts` `events`), every pass, not only the events a read just logged.
- A plan already linked (`keepers.event_ref`) pairs with its own event first, within the day and a half the list pairs in. Further off, the row says where the calendar has it and the user picks; a chat's move takes it along with a card (`followEvent`).
- A date the user gave the plan themselves (their `item.due` word, as `pinsOf` reads it) is never moved by the calendar. The row shows where the calendar has it, with a Fix each way.
- A plan moved to a time a message set says so in its history: "A message on Tue 8 Dec moved it to Sun 13 Dec, 1 PM." The near-time question names that message, never "your calendar".

## "Your calendar still says"

- The row compares the item's due with the calendar's own entry, not with the settled time. It shows only when they differ.
- When a message or the user's word moved the event, the row names it beside the entry: "Your calendar still says Sat 12 Dec, 1 PM. A message on Tue 8 Dec moved it to Sun 13 Dec, 1 PM." (`CalendarDiffers.movedBy`).
- "Fix the calendar" moves the event to the item's due, which is the time that stands unless the user pinned another. "Use <date>" moves the item to the entry, as before.

## Linked after an event changes

- After a chat or Add to Calendar adds or moves an event (`run` in `live/calendar.ts`), the open items due exactly when it now falls (the same day for a day) that are about it are linked to it, marked on your calendar, and a question about their day is settled (`pairAfterChange`). About it means the one matcher, `eventsFor`: the same words, or meaning on the Mac at 0.7 or more (`PAIR_FLOOR`, which moves only with its table: `2026-12-09_every-threshold-has-its-table.md`), never one shared word (`2026-12-09_every-screen-reads-the-one-item-state.md`).
- An item at another time is never linked by this: its Fix would move the event the user just moved.

## "Move this too?"

- On a Yes that moves an event, a linked item follows as before. An open item on the event's old day (`followEvent`, every one, no meaning floor) gets its own card under the user's line, "Move "Bring oranges to the football" to Sat 12 Dec, 11 AM too?", with Move and Not now (`MoveTooCard.svelte`).
- Move moves it to the event's new time, links it to the event, and keeps the user's word on its due, with its own card and Undo in the offer's place (`moveToo` in `live/list.ts`, `{ moveToo }` on `/api/chats/[id]`). Not now drops the card and changes nothing.
- A move made at once in a chat still names such items to the AI, which moves them with `change_item` when they are the same thing.

## Risk

- `refresh` now reads every settled move each pass. A message bound to the wrong event surely (`MOVED_FLOOR` in `truth/moved.ts`) would move a plan paired with that event. An unsure binding leaves the slot open and moves nothing.

No new setting or schema column. A list card gains `waiting` and `follow` in `chat_messages.noted`.
