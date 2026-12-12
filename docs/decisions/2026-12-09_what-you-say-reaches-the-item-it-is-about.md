# What you say reaches the item it is about

Decision (2026-12-09, @joshxpierce approved the eval 18 list fixes; G2 made them): wherever the user says something that changes an item on their list, the AI names that item by id, the list's one writer changes it with Undo, and every answer about a change says the item's date as it stands. Code reads no words to find the item.

Why: in eval 18 a chat put a groom on Friday's calendar and the item stayed Thursday; "Jess will let the plumber in" was noted and the item stayed the user's; a chat said a slide was "still due Thursday" when the item had no date; Join kept the old title and lost the user's correction; a new time from the Add box left "3pm" in the title; "at the weekend" got no date.

1. **A telling names its items.** The chat's `note` tool takes `items`: the ids of list items the telling changes. Uuli gives each back as it stands and says a note never changes the list, so the AI changes each with `change_item` in the same turn. An id that is not open is said.
2. **A new event names its item.** `add_event` takes `item`: the id of the list item the event is for. Once the event is made at the user's word, the item takes the event's time and is linked to it, with its own card and Undo. An add still waiting for Yes leaves the item.
3. **Every change says the date.** A `change_item` answer that did not change the date says the date the item has, "no date" included.
4. **A join keeps the user's title.** When only the item that joins has a title the user set, the item kept takes that title, from any Join.
5. **The Add box keeps the AI's title with a state.** A typed line that also says who has the item or where the user stands still takes the AI's title for the job after it, unless the user set the title.
6. **Change… says who has it.** Change… may set who has the item ("Jess does it now"), through the one writer, inside its Undo. It still never closes an item or says the user agreed. This amends part 5 of `2026-12-07_chat-edits-the-list.md`.
7. **A span is its last day.** The sorter reads "at the weekend" as that span's last day, and a deadline named by an event or item ("before filming") as its time. The prompt did not grow.

Code: `live/note-tool.ts` (`items`, `namedItems`), `live/calendar.ts` (`addEvent`'s `item`), `live/list.ts` (`itemForEvent`, `changeAndCard`), `watch/path.ts` (`mergeInto`, `typedBase`), `watch/edit.ts` (`holder`), `watch/sort.ts`. Tests: `apps/core/test/chat-list-tools.test.ts`, `one-path.test.ts`, `calendar-changes.test.ts`.
