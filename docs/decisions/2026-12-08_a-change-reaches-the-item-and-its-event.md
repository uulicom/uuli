# A change reaches the item and its event

Decision (2026-12-08, eval 12 gap "Chat and the list do not reach each other or the calendar"): a calendar event a chat changes takes the list items about it along, and a change asked for beside a draft is still made.

Why: Arjun asked a chat to move his Pune flight to Wednesday night. The event moved; "Fly to Mumma for Papa's surgery" stayed due Thursday. Jodie wrote "Yes take the Friday shift off. And draft me a WhatsApp to Sian": only the draft came, and nothing said the shift was left. Bron said "the sponge can wait till Saturday night": it was noted, and the event stayed.

## An event moved or removed in a chat

- After `move_event` or `remove_event` made a change at the user's word (`live/calendar.ts`, `withItems`), the list follows (`followEvent` in `live/list.ts`).
- An item linked to the event (`keepers.event_ref`) moves with it at once, to the event's new time (or its new day, for an item kept as a day); one already there stays. It gets its own card with Undo under the user's line, and the user's claim on its due, like a `change_item` that gives a new due. The reverse already held: a moved item moves its linked event (`followOnCalendar`).
- An item not linked, due on the event's old day, that may be the same thing (a shared word, or near in meaning on the Mac) is named to the AI by id, with what to do: move it with `change_item`, or close it when the event no longer happens, in the same turn, only if it is the same trip or visit. The AI judges, because meaning alone cannot tell "Fly to Mumma" from an unrelated item on that day. Nothing is moved that a tool did not move, and the answer check still marks a claim no tool made.
- A removed event's linked item is named to the AI to close; it is never closed on its own.
- A change that waits for the user's Yes changes nothing on the list yet. On the Yes, its linked items follow the same way (`2026-12-08_a-calendar-card-keeps-up-with-its-event.md`).
- A draft request keeps these tools when it asks for something beside the draft (`2026-12-08_a-draft-is-saved-as-a-file-when-asked.md`).

## A change beside a draft

- A message that asks for a draft used to change nothing at all. Now its other sentences still count (`besideDraft` in `chat/own-words.ts`): the calendar reads what they ask (`calendarAsked`), and the list tools may act when one asks for a list change in so many words ("take ... off", "mark ... done", "move ...") or as a request (`mayChange`).
- A sentence that only says what the draft should say ("Say I'll take the Friday shift off", "tell him yes") still changes nothing. A note inside a draft request is not kept, and a list change there is only offered, never made (the consent gate's `said: in_a_draft`, `2026-12-09_a-change-acts-on-your-own-words-and-can-always-be-undone.md`).

## Said, not only noted

- The calendar tools' rule now says that the user telling Uuli one of their events happens at another time is a move: `move_event`, never only a note. Unless their words ask for the move, it waits on a card for their Yes.

No new setting or schema column.
