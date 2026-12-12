# Uuli reads asks on the Mac, in any language

Decision (2026-12-09, @joshxpierce, the durable fixes plan, Phase 4): a small reader on the Mac decides whether a chat line from someone else asks the user to do something, whether the user's own line promises something, and whether a line moves a plan or calls it off. It replaces the patterns for those four only while it beats them on both rates on hand-written tests: it must find more, and it may flag no more lines that hold nothing for the user. Since the patterns went (`2026-12-09_the-list-reads-no-words-without-your-ai.md`), it is the only reader of a line with no AI.

Why: the patterns read English, and "can you" and "please" in French, Spanish and German. They missed most asks said as an order or a notice, every promise in another language, and every line in Portuguese, Italian, Japanese and Chinese. Then, only the lines the watcher flagged reached the user's AI, so a missed ask never reached the list. Since 2026-12-09 every new line goes to the sorter.

What holds:

1. **The second rate is a hard limit.** The share of lines with nothing for the user that get flagged decides how many of other people's lines leave the Mac. The reader ships, and its thresholds are set, only where that share is no higher than the patterns'. The thresholds are set on generated lines, never on the tests.
2. **The reader decides alone.** With its read, a line from someone else is an ask only if the reader says so, and no pattern word adds one. The user's own line is a promise only if the reader says so. A yes, a done and a maybe are read by the user's AI only; with no AI the user presses them.
3. **On the Mac only.** It is a logistic head over the vector the embedding model in use already makes for the line (`passage:`). The shared model and its reaction, moment and question heads are not changed.
4. **One head per embedding model.** A head made on one model is never used with another. Today only the multilingual model has one. The English model's head did not pass (below), so with the English model and no AI nothing is found, and Settings says so.
5. **A move needs a time Uuli holds.** The reader finds a move in any language; the calendar claim takes the new time from the list item the message is linked to, its due. No date is read from the words. A call-off needs no date.
6. **Only an id binds.** A move reaches an event only through a list item linked to it by id; with none, nothing is written (`2026-12-09_a-match-is-an-id-the-ai-named.md`).

The tests: 270 lines written by hand in eight languages (`tools/asks/data/tests.json`), never generated, trained or tuned on. Found is the share of the 164 lines that hold something for the user that were flagged; wrong is the share of the 106 that hold nothing that were flagged at all.

| Language   | Found, reader   | Found, patterns | Wrong, reader | Wrong, patterns |
| ---------- | --------------- | --------------- | ------------- | --------------- |
| English    | 22 of 31        | 21 of 31        | 1 of 29       | 5 of 29         |
| Spanish    | 10 of 19        | 7 of 19         | 0 of 11       | 2 of 11         |
| French     | 8 of 19         | 8 of 19         | 0 of 11       | 2 of 11         |
| German     | 9 of 19         | 7 of 19         | 0 of 11       | 2 of 11         |
| Portuguese | 9 of 19         | 2 of 19         | 0 of 11       | 0 of 11         |
| Italian    | 6 of 19         | 3 of 19         | 1 of 11       | 0 of 11         |
| Japanese   | 8 of 19         | 0 of 19         | 0 of 11       | 0 of 11         |
| Chinese    | 8 of 19         | 0 of 19         | 0 of 11       | 0 of 11         |
| All        | 80 of 164 (49%) | 48 of 164 (29%) | 2 of 106 (2%) | 11 of 106 (10%) |

By kind, found: asks 20 of 72 (patterns 17), promises 21 of 34 (10), moves 19 of 33 (14), call-offs 20 of 25 (7). The English model's head found 45 of 164 against the patterns' 48, so it does not ship.

Left: asks are still the weakest kind (most orders and notices are missed), and in Italian the reader flagged one line the patterns did not ("the dinner is Saturday at 8" as a move). At the time the writing-request detector also used patterns. The declared-draft decision of December 9 retired that detector.

Since 2026-12-09 the patterns are gone (`2026-12-09_the-list-reads-no-words-without-your-ai.md`): with no head, nothing is found. Their counts above stand as recorded (`tools/asks/patterns.ts`).

Code: `packages/models/src/asks.ts` and `readAsks` in `packages/models/src/index.ts`; `candidates` and `readCandidates` in `apps/core/src/lib/server/watch/extract.ts`; `changeOf` in `truth/moved.ts`; `tools/asks/`. Tests: `apps/core/test/ask-reader.test.ts`, `packages/models/test/asks.test.ts`.
