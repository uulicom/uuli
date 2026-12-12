# A chat changes only the item it names, and says when it could not

Decision (2026-12-06, @joshxpierce, from the fourth blind run): a chat ticks off, moves or notes only the list item the user named, or asks which one. Its answer never claims a change Uuli did not make. Since 2026-12-09 only a list tool or a `Listed:` line changes the list; a `Noted:` line never does (`2026-12-09_your-list-item-has-one-state.md`).

- A line's number is checked against the words said with it. When they share no word beyond the person's name and the words clearly name another item, that item is the one meant. When nothing else matches, the number stands.
- An item that is not a numbered line is named by its words, never by the number of a near item for the same person.
- A detail the user asks to have on an item ("put that it's about the cough on it") goes on it as their note, with Undo.
- When a change cannot be made (no such item, already closed, no new day), Uuli ends the answer with a plain line saying so and asking which item was meant.
- The line under the user's message names the item that was closed.

Why: asked to tick off "Dev's cable", which was not in the numbered list, chat ticked off Dev's Saturday ask and said it had done the cable. Asked to put a reason on an item, it said "Done" and changed only the time. Code: `noted.ts` (`checkedItem`, `keepListed`), `chats.ts`.
