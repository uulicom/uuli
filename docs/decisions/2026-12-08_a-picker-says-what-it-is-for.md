Decision (2026-12-08, @joshxpierce, after eval 11 gap 3.1): a "Did you mean" picker or a "Still right?" card shows only when a real choice changes something. It asks a plain question that says what answering does, offers only plausible options, never asks about one thing twice, and leaves a line saying what the answer did. Otherwise Uuli asks nothing and keeps the user's words as they said them.

Why: eight of eleven testers met pickers with no question and unrelated options: a scam login note offered a reveal line, a sourdough stall offered topic keywords, a note about Nora offered a parcel scam text. Fatou got the same "Still right?" card twice, and a card about her father's operation after she corrected her Spanish. Causes found in the eval copies:

- The picker searched with the note and the whole message, so any part of a long message could match. Its floor (0.55) let in unrelated things: on the eval copies they scored 0.50 to 0.66 against the note, and the things meant 0.69 to 0.87.
- With meaning unread, it fell back on the lines the answer used, whatever they were about.
- It offered the user's own told lines and topic keyword lines, which a pick cannot usefully replace, and things the same turn had just added or moved.
- Each note on a line searched on its own, so two notes offered the same option.
- "Still right?" matched by shared ids only. A reveal line about a person shares that person's id with every other line about them.
- The reveal line and the Mirror's copy of it are two claims with the same words: two cards.

What holds:

- "Did you mean" offers only the refs the chat's AI named, never a search by meaning (since `2026-12-09_a-match-is-an-id-the-ai-named.md`). The lines shown to the AI before it answers may be a shortlist by meaning: there the AI chooses.
- Never offered: the user's own claims, topic keyword claims, what this turn's list or calendar tools changed, a thing another note on the line fixes, and a thing already offered on the line.
- No meaning on the Mac, or nothing near: no picker, never the answer's lines.
- The picker asks "Which of these does what you said correct?" (Uuli's lines: your words replace the one you pick) or "Which of these is what you said about?" (an event, item or person: Uuli keeps your words with it). "Neither" reads "Neither, keep it as I said it".
- After a pick the line says what it did ("Replaced ... with your words.", "Kept your words with ...", "Kept as you said it."), kept on the note (`picked`), so a reload shows it.
- "Still right?" asks about a sibling by id only, never by meaning and never a topic's line: on a card, every one left open; in a chat, none, since its AI was given them and settles each (`2026-12-09_a-match-is-an-id-the-ai-named.md`).
- Claims that read the same are one card, within one correction and across the notes of one line.
- The card says what it asks ("Still right after what you said? Uuli also thinks this:", "Yes, keep it", "No, not right"), and after an answer it stays as one line saying what was done, with Undo.

No schema column and no setting: `picked` lives in `chat_messages.noted`. The floors were measured on eval 11's copies with the English model, a small sample; eval 12 checks them.

Not done: "That's wrong" on a chat answer still builds a "Did you mean" from the lines the answer cited (`correctAnswer`), but no screen shows it.

Code: `apps/core/src/lib/server/truth/candidates.ts` (`pickOptions`), `truth/bind.ts` (`stillRightFor`), `ask.ts` (`offerNear`), `noted.ts` (`askedOn`, `answerAsking`, `withStillRight`), `lib/truth/asking.ts`, `lib/truth/StillRightChip.svelte`, `routes/(app)/chats/[id]/+page.svelte`. Tests: `apps/core/test/picker-purpose.test.ts`, `fix-candidates.test.ts`, `truth-about.test.ts`.
