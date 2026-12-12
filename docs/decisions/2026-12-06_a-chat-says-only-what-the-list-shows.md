# A chat says only what the list shows it did

Decision (2026-12-06, @joshxpierce, from the fifth blind run): what a chat says it changed comes from the list after the change, in Uuli's words, never from the AI.

- The AI writes the Listed line and is told never to say itself that it added, moved, set or ticked off anything. Uuli ends the answer with what it did ("Moved ... to Wed 2 Dec, 8 PM.") and what it could not do.
- Uuli has no timed reminders. A time goes on the list, and Uuli says nothing will pop up then. A real timed reminder is a later decision.
- Every list change from a chat shows under the user's line with Undo, a new item too.
- A chat names Get it ready or Add to Calendar only for an item whose list line says it has that button, and says what it makes there.
- A chat sees only its own conversation. Asked about another chat's answer, it says it cannot see that chat, never that Uuli did not say it.

Why: "Remind me tonight at 8" got "Done. I've set it for 8 tonight" while the item moved to the wrong day with no time. A tester was sent to Get it ready on an item without it, and to send a text with one that makes a payment note. "Put it on my list" beside a draft got "I can't set a reminder from here".

Code: `noted.ts` (`keepListed`, `DID`), `chats.ts`, `chat-saves.ts`, `watch/context.ts` (`buttonsOf`), `ask.ts`.
