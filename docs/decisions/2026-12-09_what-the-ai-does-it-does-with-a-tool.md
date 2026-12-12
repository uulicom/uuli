Decision (2026-12-09, @joshxpierce, the durable fixes plan, round 2 step 2): what a chat's AI does, it does by calling a tool with fields. Uuli no longer reads lines the AI writes at the end of its answer (`Listed:`, `Forget:`, `Used:`, `Bucket:`, `Saved:`), and no longer checks the answer's sentences against the facts or the calendar. Uuli's code checks only what the AI declared in a tool's fields, through the one consent gate, with Undo.

Why: each control line was a promise in prose that code then parsed. A missing line, a line in another language or a line in the middle of the answer did nothing, and every fix added words to a parser. The owner's rule: the AI decides what things mean; code guards what leaves, writes through one writer with Undo, and checks that what the AI declared is what happened.

What holds:

1. **One tool for each old line, on every path.**
   - "put it on my list": the list tools (`add_item`, `change_item`), as before. `Listed:` is gone.
   - "forget that": `forget`, with the numbers of the lines and `because`. `Forget:` is gone.
   - The lines an answer rests on: the `sources` field of the answer's shape, with their numbers (`2026-12-09_a-chat-answer-is-a-declared-shape.md`). `Used:` and the `[n]` marks in the answer are gone.
   - Which bucket's calendar, account, address or money: `set_bucket_use`, with `because`. `Bucket:` is gone.
   - "save it to my drafts": the `draft` tool with `save` and a title. `Saved:` is gone; what the buttons do is still told to the AI (`BUTTONS_RULE`).
2. **A care they did is marked done by id.** Each line under What matters to them carries its id (`care:<id>`). `change_item` with that id, status `done` and `because` marks it done and puts a card under their line with Undo.
3. **Installs and commits rest on `because`.** `install_tool` and `commit` take `because`, their own words this turn, and pass the consent gate. No code reads "installs are fine" or "go ahead and commit" from the message any more; a change without a `because` they typed waits on its card.
4. **No check reads the answer's prose.** The sentence check (`answer-check.ts`), the clash reader (`answer-review.ts`) and their fact sheet (`answer-facts.ts`) are deleted, with the notes they wrote beside an answer (`chat/notes.ts`). A wrong answer is fixed by "That's wrong", which works by id.
5. **No code reads the user's line for meaning.** `keep-told.ts` (is it a fact, a style, a day note, a request to remember), `plain-told.ts` and `chat/answer-closes.ts` (is this a yes to "is that done?") are deleted. The Remember button asks instead: "Keep as a note" or "Add to list". A line typed on What matters is kept as a care, as typed.
6. **Writing style is counted, not judged.** `writing/style.ts` keeps the counts (`measure`, `sentencesOf`, `profileOf`). Its word lists (signature phrases, contractions, "never uses") are gone; the AI writing the voice guide reads the sample and says what they never do.
7. **Learned lines go in Uuli's words.** No chat learns lines any more. A line learned before goes out as Uuli's guess in its statement until the user says "That's me". No code decides that a quote "says no more" than the statement.

Every new tool is a live tool that keeps (`LIVE_TOOLS`) and has its exit in the gate (`live:forget`, `live:sources`, `live:set_bucket_use`). What each answers the AI is Uuli's own line, and at most the values the AI itself passed: nothing more of the user's leaves.

Replaces: the `Saved:`, `Listed:`, `Forget:`, `Used:` and `Bucket:` lines wherever they were described, and the checks of `2026-12-09_uuli-speaks-only-from-state-or-stays-silent.md` that read the answer's sentences (amended there in place).

Code: `apps/core/src/lib/server/chat/forget.ts`, `recall/used.ts`, `life/picks.ts`, `chat-saves.ts`, `live/care-done.ts`, `live/installs.ts`, `live/writes.ts`, `you-told.ts`; tests `apps/core/test/chat-control-tools.test.ts`, `installs.test.ts`, `live-writes.test.ts`, `life-buckets.test.ts`, `answer-sources.test.ts`, `correction-retires.test.ts`.
