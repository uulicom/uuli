# A chat answer is a declared shape

Decision (2026-12-09, @joshxpierce, after eval 17 and the replay that followed): a chat's AI gives its answer as a fixed shape, `{ answer, sources }`, through the AI app's own structured answer (`--json-schema` for Claude, `--output-schema` for Codex). Uuli shows only the `answer` field. No code guesses which of the AI's text is the answer.

What always holds:

1. **The shape is the answer.** `answer` is the whole reply as the person reads it, in Markdown. `sources` holds the numbers of the lines it rests on. Uuli shows the lines it names that were sent, and nothing else (`sourcesUsed`).
2. **One rule tells the AI the shape** (`ANSWER_SHAPE_RULE` in `ask.ts`): only the answer field is shown, so write nothing outside it. The AI still looks things up with its tools first; the app holds the answer until it fills the shape.
3. **The answer streams as it is written.** Claude fills the shape through its `StructuredOutput` call, in pieces; the chat's progress reads the `answer` field from those pieces as they come (`answerSoFar` in `ai/turn-text.ts`, reading the JSON's structure, never its words). Codex's answer arrives whole, as before.
4. **An empty answer is said from state.** When the answer field is empty, the answer is the plain line of each thing the turn kept or changed, in its card's words. With nothing changed the turn is kept as failed, says so, and has Try again (`saidFromState` in `ask.ts`).
5. **What is gone:** the `sources` tool, reading the answer out of the turn's texts for a chat, the count of text written before `sources`, and the "look it all up, then write once" instruction.

Why: eval 17 (9 Dec 2026), gap 3.1, seven of ten testers saw a bare or cut answer. First the answer was cut at the last read. Keeping every text fixed that, but a replay showed a second fault: the AI did its reads, thought briefly, called `sources`, and wrote only a closing line, never the body. Guessing which text is the answer could not fix a body that was never written as text. A test on 9 Dec showed both apps call Uuli's tools and then return the whole answer in the shape, which they support directly.

Code: `ANSWER_SCHEMA` and `ANSWER_SHAPE_RULE` in `ask.ts`, `answerSoFar` in `ai/turn-text.ts`, `AnswerProgress.shaped` in `chat-progress.ts`. Tests: `test/turn-text.property.test.ts`, `test/chat-progress.test.ts`, `test/ask.test.ts`.
