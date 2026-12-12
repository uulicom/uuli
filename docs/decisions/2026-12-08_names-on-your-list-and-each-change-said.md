# Names on your list, and each change said

Decision (2026-12-08, eval 12 gaps "Names show as contact 2" and "The list box applies one of several changes, silently"): Your list shows the names the user knows, and a line typed in the Add box that says several things does each of them and says so.

Why: Priya and Ray saw "Bring contact 2 £12.50" and "Take in contact 3's parcel" on Home and Your list. Ray typed three changes in one line ("Paid Gary... Brian asked me to bring the club scales back... Karen's tea is Saturday the 19th not the 21st"): only the tea moved, and nothing said the rest was lost. Arjun's flight and bank call in one sentence went the same way.

## Names

- Cause: since the one path in (`2026-12-08_one-path-into-your-list.md`) the sorter writes each item's title. Its call is an exit that names people by their labels ("contact 2", gate exit `sort`), so the AI wrote the label into the title, and the title was kept as written.
- Now each title the sorter gives, and each item read (`reads/ai.ts`, exit `read`), has every "contact N" put back as the name it stands for (`withContactNames`, `contactNames` in `gate/names.ts`) before it is kept. The AI still hears only labels: nothing new leaves the Mac.
- A title kept with a label before this fix is named on the next refresh (`nameLabelledTitles` in `watch/keepers.ts`). Words the user typed are never changed, and a number never given out stays as it is.

## Several things in one line

- With sorting on, the Add box's one call (purpose `change`) is told the line may say several things, and answers one entry per thing, each with the words of the line it is about (`part`, copied word for word; `sortWithAgent`'s `parts`). A part the line does not hold word for word makes the whole line one thing, as before.
- Each part takes the one path on its own: a change to the item it is about, or a new item in its own words, as typed. Two parts about one item are one change.
- One Undo takes all of them back, the latest first (`joinUndo` in `undo.ts`).
- The line under the box says each part: "Marked ... done.", "Added ...", "Changed ...". A part step 1 tied to an item that then changed nothing says "Nothing changed on ..." and is never added as a new item. A part the rules held says it was kept out.
- With sorting off or no AI, the rules read the line sentence by sentence: each sentence that changes an item is that change, a change line naming no item goes with the one before, and the rest, together and as typed, is one new item. One sentence, or none that changes an item, is the whole line as before.
- In a chat, the list tools' rule now says a message with several things is a tool call for each, then a short line for each, and for any not done, that it was not and why.

## Taking an item on in plain words

- "So I'm on that one", "That one's mine" and "I'll take that one" say the user will do it, as "I'll do it" does (`YES` in `chat/own-words.ts`), so a chat may take the item on (Theo had to say "Mark it as mine"). A question never does.

No new setting or schema column.
