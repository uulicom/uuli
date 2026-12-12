# Command K finds as you type

Decision (2026-12-07, @joshxpierce: Command K searches straight away): the Ask or jump box (Command K) shows what Uuli keeps as you type: files, pages, messages, mail, list items, people, chats and Memory, grouped in that order, at most five a group, with "Ask Uuli" always the last row. It searches only on this Mac and sends nothing anywhere, so it writes no ledger row.

- One endpoint, `/api/find`. Passages by their words (every word typed, each as a prefix) and, from four letters, by meaning at 0.6 or closer, higher than recall's 0.52, because a word or two in a box is a short query. Files also by name, people by name or handle, Memory's topics and conclusions as the truth layer has them, open list items as they stand. Hidden nodes never come.
- The guard on the screen: the user's own never-say rules and the secret check judge every hit before it shows, as they judge the user's own words. The categories kept from their AI (Health, Money and the rest) do not hide the user's own Mac from them, since nothing here reaches an AI. What was held is said in counts only: "Not shown: 1 by your rules."
- A list item opens on Your list, a person or a Memory line opens in Memory. A file, a page, a message or a mail opens a preview in the box: a file with Show in Finder (by its id in memory, only inside the home Uuli reads, never from a test copy), a page with its own link, opened in the browser only by a click. "Ask Uuli about it" starts a chat with a question built from the name, the sender and the day, never someone else's words.
- A question (a question mark, a question word first, or four words or more) rests the highlight on "Ask Uuli", so Enter asks; a name rests it on the first thing found.

Why: in the eighth blind test Uuli finished 4 of 13 find tasks. People reached for the box first and it only knew screen and chat names. Measured on an invented memory of 30,000 passages, 5,000 nodes and 1,500 list items: 25 to 55 ms a search, about 140 ms for three letters that match thousands.

Code: `apps/core/src/lib/server/quick-find.ts`, `apps/core/src/lib/shell/Palette.svelte`, `find.ts` and `palette-words.ts` beside it; tests in `apps/core/test/quick-find.test.ts`.
