# One path into your list

Decision (2026-12-08, @joshxpierce, eval 11 gaps 3.3, 3.9, 3.15 and 3.16, option A): every line that may change Your list takes one path. Step 1 finds the open item it is about. Step 2 changes that item: new, merge, move, rename, close, or waiting on them. The user's own AI does step 1 for new lines from messages and mail, and "Let my AI sort what Uuli flags" is on by default. The rules on the Mac stay as the fallback and as the check on what the AI says.

Why: items took the first message's words and date and never heard the rest. A pickup moved to Monday in another chat stayed on Sunday. One ask on Discord and in Messages showed twice. Titles were raw lines ("I'll send it at the weekend"). The Add box cut words and missed dates a chat would read.

## Step 1: find

- With sorting on, one small call per batch of up to 40 lines: the lines the rules flagged, and new lines in a conversation with an open item or that name a change or a date. Each goes with the two lines before it. The 30 nearest open items go too, by title only, numbered. Other people's words and titles go fenced. Each call is in What left this Mac first, purpose `sort`.
- The AI answers per line: the item's number or none, the change, the job's title, and the due as an ISO day or time.
- The Mac checks the answer. Only an item number it was shown counts. The due must be ISO, else nothing is written for the line; it is never read again from the words (replaced 2026-12-09 by `2026-12-09_the-sorter-gives-the-day-and-the-mac-checks-it.md`). A title must hold no secret and nothing a never-store rule names.
- Off or with no AI: the rules as before (`keep`'s matching, `noticeChanges`, `noticeDone`). A failed call's lines wait for the next sweep and go again in smaller batches; only after the third failed call do the rules read them (`2026-12-08_a-failed-sort-is-tried-again.md`). When the AI read a line, the rules leave it alone: its reading, none included, is final.

## Step 2: apply

- A line about an item joins it: its id goes into the item's evidence, its words into the history, and the item's date and title are read again, the latest line winning.
- What the user set themselves is pinned: a date they gave, a rename, or words they typed. A later line from someone else cannot change it; the history says what they said instead. The user's own later line can.
- Close from the user closes. Close from someone else asks "Looks done?", as before.
- Waiting moves the item to Waiting on them through `setWaiting` (`watch/waiting.ts`), the one way an item waits, so "Mine again" takes it back (`2026-12-08_your-list-says-what-state-each-thing-is-in.md`). It waits on the person the line names (`Found.who`, through the door), else the item's own person.
- A new thing is made as before: `keep` for a message, `remember` for anything typed.

## The Add box

- It is the same as saying it in chat. With sorting on, one call (purpose `change`, the user's own words and the open items' titles) finds the item it is about; Change…'s writer then makes the change without asking the AI again. Off, or on a failed call, the line is one new item as typed; a change is made on the item's card (2026-12-09).
- A new item takes the AI's checked title (`checkedTitle`: no secret, the door) and its ISO due. With no AI, or a title that fails the check, it keeps every word as typed, date phrase included, and no date is read from them. The event keeps the words as typed either way. (Amended 2026-12-08 by @joshxpierce, ruling 1 after eval 14: a raw line such as "The ski deposit isn't done, Olivier is paying it" is no title. Before, every word was kept, which replaced the Add box part of `2026-12-07_chat-edits-the-list.md`.)
- What the AI reads as nothing for the list (`none`) adds nothing: the box says "Nothing added for …" and keeps the line, so it can be typed again. It is never added in its own words.
- Waiting means someone else has it now: the user asked them, handed it on, or someone said they will do it ("Olivier will pay it after all"). The sorter names who (`who`), and the item waits on that person, else on its own person. Someone else taking a job on is never a close.
- The items closed in the last 7 days go after the open ones, marked closed lately, so "it isn't done" can open one again (`reopen`, by its number, `closedItemsFor`). A reopen and what follows it ("Olivier is paying it, I'm waiting on him") are one Undo.
- Two entries about one item are applied in turn, each its own change ("Thursday now" and "it's about the boiler"); before, the second joined the first and only the first op ran.
- The sorter is told, for typed lines only: one job said at two times is a move plus a new item; a promise the user types is its own item, never merged into another.
- While Uuli reads the line, the box says so ("Adding", and one muted line), and a second Enter does nothing.
- Its date is the AI's ISO due. Nothing on the Mac reads one from the words (2026-12-09).

## Change…

- Its AI is also shown the other open items. When the user says this one is the same as another ("same as Gloria's one"), the two become one item inside the same Undo.

## Who goes through it

- Messages and mail: `processors/commitments.ts`.
- The Add box: `/api/remember` (`addTyped`).
- A chat's add and Listed line, and the connected AI's capture: `remember`, which finds the same item first.
- Change…: `watch/edit.ts`.
- An answer to Uuli's question about an item and a calendar change call `apply` with the item and the op.

## The switch

- "Let my AI sort what Uuli flags" is on until the user turns it off. A save from before holds `aiSort: false` the user never picked, so only a flip of the switch (`aiSortChosen`) counts.
- Setup says it in the sentence over Read my Mac when messages or mail are picked. Settings says what goes.
- Hard rule 1's line for this exit now names the new lines and the Add box line.
- With sorting on, Uuli's reads of what each item is about (purpose `read`) also run, as they did with the switch on before.

No schema column of its own: `waiting_on` is the states decision's.

Code: `apps/core/src/lib/server/watch/path.ts`, `watch/sort.ts`, `routes/(app)/list/+page.svelte`, `watch/edit.ts`, `watch/dates.ts`, `watch/box-change.ts`, `watch/state.ts`, `processors/commitments.ts`, `routes/api/remember/+server.ts`. Tests: `apps/core/test/one-path.test.ts`, `test/remember.test.ts`, `test/first-run.test.ts`.
