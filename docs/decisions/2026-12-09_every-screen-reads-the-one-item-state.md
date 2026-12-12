# Every screen reads the one item state, and an item and its event stay linked by id

Decision (2026-12-09, @joshxpierce, the round 2 plan, Shape F): every label, section and count on a list item is read from its one state (`answerOf`, `sectionOf`), never from a column, an id's prefix or a history string. An item and its calendar event are linked by id, and the link is kept current at every change. A pair is found by one matcher: the same thing by its words or its meaning, never one shared word.

Why: screens and links read around the state. A card said "You said yes" for an ask handed to someone else while the stored state was right. An ask just answered folded into "Older" because it was found long ago. "Add to Calendar" showed for an item whose event had a title in another language. A moved occurrence got a new id while its item kept the old one and read another week's occurrence.

What holds:

1. **One label for each state.** `labelOf` in `apps/core/src/lib/keepers/item-state.ts` reads who has it, the answer and who asked. Someone else holding it says who has it, and a yes only when there was one. Every card asks it. Home, Your list, the order and a chat's list lines read the answer through `answerOf`, `takenOn` and `saidYesTo`, not the `committed` column.
2. **A change makes an item live again.** An ask sits in "Older" only when its last change (`changedAt`: the newest history line, else when it was found) is over a week old. "Clear these" takes the same ones.
3. **One link, kept current.** A link whose event is gone is replaced (`linkEvent`). A move that gives an occurrence a new id hands it to the items it is about (`handLink`). A chat's change to an item pairs it with its event at once (`pairItem`), as an event a chat adds or moves pairs with its items (`pairAfterChange`). A linked item offers no "Add to Calendar". Of a repeat, only an occurrence within a day and a half of the item's due is its own.
4. **One matcher.** `eventsFor` in `truth/linked-event.ts`: within a day and a half of the due, not cancelled, the same title exactly; never by meaning (`2026-12-09_a-match-is-an-id-the-ai-named.md`). It replaces `calendarPartner`'s shared-word pairing.
5. **The watcher passes the same near check as a typed item.** A new item from a message that is near an open one (`nearItem`: same person, near in meaning, any kind) shows "Same as …?" with Join and Keep both on its card. Nothing joins without the tap. A full promise near in meaning to an ask the user already took on, in its conversation, joins that ask as evidence.
6. **The Add box says one item's change once.** Parts of a typed line that name the same item go to the writer as one change (`onePerItem`), so a no and a rename of one item are never two changes.
7. **A rule change that worked is not an error.** The rule tools answer a change they made with a line, so the AI never hears it failed.

Amends: part 9 of `2026-12-09_your-list-item-has-one-state.md` (the watcher's near check). Replaces: in `2026-12-08_the-list-and-the-calendar-read-one-time.md`, `calendarPartner`'s shared words.

Code: `lib/keepers/item-state.ts`, `lib/keepers/SameAs.svelte`, `truth/linked-event.ts`, `watch/keepers.ts`, `watch/path.ts`, `order/rank.ts`; test `apps/core/test/item-state.property.test.ts`.
