# A reveal question says what it expects

Decision (2026-12-09, @joshxpierce, round 2: the AI decides what things mean): a reveal line asks a question only when the AI that wrote it gives one in a field, `question: { text, expects }`, where `expects` is `yes_no` or `open`. No code reads a line's wording to find a question or to decide how it is answered.

What holds:

1. **The screen answers by the field.** A line whose question expects `yes_no` gets Yes and No; one that is `open` gets a box for their own words. A line with no `question` asks nothing and shows no answer, whatever its punctuation.
2. **The answer is kept as the user gave it.** It becomes something the user told Uuli, through the same door as every told line, bound to the line's claim by id: the question as its AI wrote it, then "Yes." or "No." for a button, or their own words as typed. No sentence is turned round, and their words are not rewritten. It shows under the line, marked "You answered", with Undo. The line itself is not marked wrong: That's wrong stays for that.
3. **A button answers only a yes-or-no question.** The server finds the question by the line's claim id in the latest reveal. "Yes, that's right" in Memory answers it when the line's question expects yes or no, and otherwise marks the line still right.
4. **A moment stays only as a question it gives.** A truth resting only on moments is kept, at low confidence, when it gives `question`; a "?" at the end of its sentence counts for nothing.
5. **The focus question is open.** The reveal's last question asks what they want to work on: its own choices and a box, never Yes and Not quite.

Why: the yes-or-no reading was a first-word pattern in English, and the answer was turned into a statement by another pattern. A question in any other language, or worded another way, got the wrong controls.

Replaces: `2026-12-06_uulis-questions-take-an-answer.md`.

Code: `apps/core/src/lib/server/reveal/write.ts` (`askOf`), `reveal-answers.ts`, `lib/reveal/RevealQuestion.svelte`; test `apps/core/test/who-and-asks.property.test.ts`.
