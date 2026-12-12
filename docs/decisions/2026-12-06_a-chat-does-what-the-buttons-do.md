# A chat does what the buttons do, or names the button

Decision (2026-12-06, @joshxpierce, from the fourth blind run): a chat never says Uuli cannot do something another screen does.

- "Save it to my drafts" saves the draft to Uuli Drafts through Make something's own save, journaled with Undo. Uuli, not the AI, adds the line saying where it went.
- A chat does not add to the calendar or send a message. It names the button: Add to Calendar on the item in Your list, and Get it ready, then Send in Messages (or Copy), for a reply. A send stays the user's approval of that exact send, held with Undo, and a scratch copy never sends.

Why: testers were told "I can't save it to your drafts", "Uuli can't add events to your calendar" and "I can't send it" while Make something, Your list and Get it ready do each. Sending and opening Calendar from a chat would skip the user's own press on the exact thing. Code: `chat-saves.ts`, `chats.ts`.
