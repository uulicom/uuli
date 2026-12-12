# A chat reads what you tell it once

Decision (2026-12-08, @joshxpierce, reveal review item 6): a chat learns with the AI's tools on too, keeps one fact told once as one line, and can say what a reveal chapter opened with when the question names it.

Amended (2026-12-09): `Learned:` and `Noted:` lines are gone, with `LEARNED_RULE`, `readLearned` and `notNoted`. What the user tells is kept once, by the `note` tool, in their own words (`2026-12-09_what-you-tell-uuli-is-kept-in-your-words.md`). The first two points below are history; chapter openers stand.

Why: learned lines ran only with the AI's tools off, so most chats learned only through Noted lines. With both on, the same fact could be kept twice: once as a Noted line, once as a learned line. And a question about a chapter of the reveal found only the headline and the observations, never the chapter's own opener.

- **Learned lines with tools on.** Only with "Learn from my chats" on, a short message and no writing request, as before. With the tools on, the AI writes `Learned: fact | You're vegetarian | I'm vegetarian now` (or `Learned: relationship | Sam | brother | my brother Sam lives in Leeds`) before its Used line. Uuli takes the lines off the answer, never shows them, and keeps one only by the same checks as the structured answer: its quote word for word in the user's own first-person words, not quoted, every rule by word and meaning. With the tools off the structured answer stays.
- **One fact, one line.** A learned line that says what a Noted line of the same answer says (as close in meaning as two notes that are joined, about the same words) is left out. The Noted line keeps it as something the user told Uuli, with its Undo.
- **Chapter openers.** In a chat, a question that names a reveal chapter by a word of its title, or names the part of life it is in, gets that chapter's opener as a line under "Who the user is", marked as Uuli's guess. At most two. Only while every line it rests on stands, and none after a Forget made after the reveal. Not in the panel, Make something or the MCP server.

Code: `apps/core/src/lib/server/learned.ts`, `ask.ts`, `recall/truth-lines.ts` (`chapterLines`). Tests: `apps/core/test/learned.test.ts`, `test/findings.test.ts`.
