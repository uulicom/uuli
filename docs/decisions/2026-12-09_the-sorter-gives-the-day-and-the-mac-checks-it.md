# The sorter gives the day, and the Mac checks it

Decision (2026-12-09, @joshxpierce, round 2 part three, Shapes J and K): with "Let my AI sort what Uuli flags" on, what the sorter says about a line stands. Its kind, title, due, who has the job and where the user stands are kept as given. The Mac never reads a date, a yes or a maybe from the line's words. It only checks the format and the ids, and writes through the list's one writer.

Why: the Mac read the sorter's date again from the words, and its own reading won. "The Saturday" became the wrong Saturday, "noon my time" became noon here, a reply that said "can we discuss?" became a yes, and a title lost words with the date. Each fix added a pattern; each pattern missed the next wording.

What holds:

1. **The due is ISO.** `due` is YYYY-MM-DD, or YYYY-MM-DDTHH:MM on the user's clock, or with a zone. It is stored as given. Anything else is refused, and nothing is written for that line. The sorter reads weekdays from the calendar it is given and the line's sent time, which now carries the user's offset from UTC.
2. **A day from a listed item is named by its number.** `due_from` is the number of a dated item the call was shown. A number it was not shown is refused. With no due of its own, the line takes that item's day and rests on it. A due that differs from that item's day is kept, and the card asks which day it is. It is never corrected.
3. **A time on someone's own clock.** When the sorter says a time is the sender's own (`their_clock`) and no zone was named, the Mac uses the zone the user set for that person, by their id, and the history says both clocks. With none set, the time stays as given and the card asks "Where are they?". The answer is kept for that person. Nothing guesses a zone from a country, a number or a city. Nothing about the person's zone leaves the Mac.
4. **The title stands.** The sorter's title is kept as it gave it, once it holds no secret, no one-time code and nothing a never-store rule names. No date phrase is cut out of it, and no name is swapped in.
5. **One writer.** A new item from a message is made once (`addItem`), then its holder and the user's answer go through `applyChange`, as a typed change does. "I'll chase it Monday" from someone else waits on them. A reply to an ask sets the answer the sorter gave: yes, no or maybe.
6. **No sorter, no yes.** With sorting off, or no answer given, a reply joins the ask as evidence and the answer stays asked. The card shows "You replied ..." with its buttons. The maybe word list no longer decides anything.
7. **The Add box.** With sorting on, the sorter's title and ISO due. With it off, or when the call fails, the line is one new item in the words as typed, with no date read from them. The card's picker sets one.

Code: `apps/core/src/lib/server/watch/sort.ts`, `watch/keepers.ts` (`keep`, `replied`, `addItem`, `answerZone`), `watch/path.ts`, `watch/context.ts`, `life/place.ts` (`personZone`, `wallTimeIn`), `routes/api/keepers/zone`, `lib/keepers/AskCard.svelte`. Test: `apps/core/test/sorter-fields.property.test.ts`.
