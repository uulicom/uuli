# Only a fact you told is kept as one

Decision (2026-12-08, @joshxpierce, eval 13 fixes): when Uuli adds a note of its own for a part of a message the AI did not note, the part must open with its subject ("I", "we", "my sister", after at most a short time or place such as "on weekends"), and the moment model on the Mac must not read it as an ask about the answer (a format, a rule, a pick, a yes or a question to learn, at `ASKS_ABOUT_ANSWER_AT` 0.45) or as putting something right (`CORRECTION_AT`). A note covers a part by its words, as before, or by meaning (`SAME_NOTE`). A bare "yes" or "no" to a reveal question keeps no words of its own: the fact it answered is what shows.

Replaced (2026-12-09) by `2026-12-09_what-you-tell-uuli-is-kept-in-your-words.md`: the Mac no longer picks facts out of a message by their wording, so the subject and moment-model tests below no longer run.

Why: in eval 13, eight testers found requests and remarks under What you told Uuli: "Plan Thursday the 10th for me", "Give me a straight answer", "Winner was me for once", "OK I've frozen it in the app" beside the full fact, and Bron's bare "yes". The extra-note path counted any part with "me" or "my" as a fact, and the AI's own note on the same thing in other words did not cover it.

- An order opens with its verb and a remark with something else, so neither opens with its subject. "I'd" is left out: it says what someone would like as often as what they did.
- Measured with the moment model: real facts scored 0.02 to 0.06 on the ask kinds; "Give me a straight answer" 0.90 as a format, "I don't just want a yes" 0.51 as a pick.
- Without the moment model or the embedder on the Mac, the subject rule and the words rule still hold.

Code: `apps/core/src/lib/server/truth/bind.ts` `answerLine`, `truth/now.ts` (a bare answer's fact shows in Memory). Tests: `apps/core/test/other-chats.test.ts`, `truth-bind.test.ts`.
