# A due Uuli works out is offered, never set

Decision (2026-12-09, @joshxpierce, round 2 Shape L): when a chat's AI works out a due the user did not say ("tell them by Friday 11:30, 48 hours before the pickup"), it calls `change_item` with `worked_out: true`. The consent gate never acts on that call, whatever `because` holds. A card waits under the user's line with Set it, the item keeps the offer, and the list's picker shows it first, "as Uuli worked out". Only the user's press sets it. An item that already has a date is not offered one.

Why: a worked-out deadline lived only in the answer's words. The item kept no due, so "I'll do it" and the picker had nothing to offer, and the user had to type it again.

## What holds

1. **An offer, never a change.** `worked_out` is a typed field. Code never reads the answer or the `because` to decide it; `because` only becomes the card's reason, through the door first.
2. **Only for an open item with no date,** and only a due: a call that also names a holder, an answer, a status or a title is refused, so a press sets only what was offered.
3. **The item carries the offer** as a history line (`worked`). It is a note, not a state change: the item's state moves only through the list's one writer, on the press.
4. **Waiting is counted.** A list change that waits on a card counts as waiting in the turn's log, like a calendar or file change (`turn.list.offered`).

## In the same change: the list tools read what the AI declared

- `add_item` takes `top` (the top of the list, today when it has no due) and `same_as` (an open item's id) in place of reading "at the top" in the title and guessing the same job by meaning. A `same_as` the list does not hold is refused and nothing is added. "Same as '…'? Join" is asked only when the AI names the id.
- A title is kept as the AI gave it. Code no longer strips date words from it.
- `holder` is compared exactly: "you", "them" or a name.
- After a calendar event moves, every open item on its old day is named to the AI by id, or offered as "Move this too?", with no meaning floor (`ABOUT_EVENT_FLOOR` goes).
- A change's answer ends with the item's line as it stands now, from the one fact sheet (`itemLineNow`).

Amends: the `nearItem` and `topOfList` lines of `2026-12-09_your-list-item-has-one-state.md` and `2026-12-08_a-promise-in-chat-is-one-item.md`, line 8 of `2026-12-07_chat-edits-the-list.md` for chat tools, and "may be about it" in `2026-12-08_the-list-and-the-calendar-read-one-time.md`.

Code: `changeItem`, `offerWorkedOut`, `addItem`, `followEvent` in `apps/core/src/lib/server/live/list.ts`; `workedOutDue`, `dueChoices` in `apps/core/src/lib/keepers/types.ts`; `AskCard.svelte`. Tests: `apps/core/test/due-worked-out.property.test.ts`, `apps/core/test/chat-list-tools.test.ts`.
