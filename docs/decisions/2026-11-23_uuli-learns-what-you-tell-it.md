# Uuli learns what you tell it in a chat, with your yes

Current scope: automatic personal notes require Learn from my chats to be on. With it off or unset, Keep as a note saves the selected message when the user clicks. Earlier notes remain reviewable.

Decision (2026-11-23, @nickd-ai): with "Learn from my chats" on (off by default), when the user tells Uuli something about themselves in a chat, Uuli keeps it as a line in their words, shows it, and lets them take it back.

Amended (2026-12-09): a chat no longer learns `Learned:` lines or asks for the learning schema. What the user tells is kept by the `note` tool in their own words (`2026-12-09_what-you-tell-uuli-is-kept-in-your-words.md`). Lines learned before stay, with That's me, Edit, Remove and Undo as below.

- **Where.** Only a chat with Uuli, only a message of at most 600 characters (`LEARN_MAX_CHARS`) that is not a request to write something. Never the panel (a selection there can be someone else's words) or Make something.
- **With the AI's tools on** (2026-12-08, @joshxpierce, reveal review item 6). Learning first ran only with the tools off, because the lines came in a structured answer, and a call with tools streams plain text. It was off for most chats as a result. Now, with the tools on, the AI writes each line as a `Learned:` line, taken off the answer like a Noted line (`LEARNED_RULE`), and kept only by the same checks: the quote word for word in the user's own first-person words, every rule. With the tools off the structured answer stays. A learned line that a Noted line of the same answer already says is left out, so one fact is kept once (`docs/decisions/2026-12-08_a-chat-reads-what-you-tell-it-once.md`).
- **How.** The chat's own request asks, beside the answer, for at most three short lines the user said about themselves. No second request; nothing new leaves the Mac. Code keeps a line only when its quote is in the user's message word for word, speaks in the first person ("I", "my", "we"), and is not inside a quoted or fenced block. About another person, only who they are to the user.
- **Guarded before it is kept.** The secret check, every built-in category left on, and every rule of the user's, by word and by meaning. A caught line is not kept and not shown.
- **What the user sees.** "Learned: ..." with Undo, only after the line is kept. What matters, "What you told Uuli", lists these and the user's own "That's wrong" words, each with Remove; a learned line also has "That's me", or "You said this isn't right" once corrected. Settings keeps the switch.
- **Where it goes.** Later chats, the panel and Make something send learned lines with what the user told Uuli, after their corrections and own words (which always keep their room), nearest the question first (newest first with no question). The call's gate holds each with the rules as they are then. The AI connected through Connect gets lines confirmed with "That's me" as what the user said, and an unconfirmed line marked as Uuli's guess (`2026-11-27_one-picture-of-you.md`). Its `how_i_work` tool also gives confirmed or added cares and the preferences the user's answers formed, people as roles, guarded as they leave, never a score. A care follows its own rule (`2026-11-25_what-you-care-about.md`).
- **Guesses and corrections.** An unconfirmed belief or a care Uuli is sure of reaches the user's AI marked as a guess, never as fact; a line the user marked not true reaches it in their own words, never the claim.
- **Taking it back.** Undo, Remove, or the switch off with "Remove all" deletes the line and the words it came from. Deleting the chat it came from does not: the chat, its messages and every copy of its title go, and the line stays on What matters until removed.
- **Why.** A new chat should know what the user said in the last one. Asking in the same request costs no new call; the quote and first-person checks keep the AI from inventing a fact or taking someone else's words as the user's.

A chat's `Noted:` lines are a separate path that needs no switch: `2026-11-26_uuli-keeps-what-you-tell-it.md`.

Code: `apps/core/src/lib/server/learned.ts`.
