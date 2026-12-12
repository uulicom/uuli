# How sure Uuli is, and who decides

Decision (2026-11-25, @joshxpierce): everything Uuli does serves the user's quality of life: easier work, less noise, closer people, more of what they love, more time. From day one Uuli forms a short, confidence-scored picture of what the user cares about, reads what each thing on their plate is about, orders it by why it matters, gets it ready to send for their yes, and learns from every correction.

How confidence works:

- Every care has a score from 0 to 100. Under 50 Uuli keeps watching; 50 to 84 it asks; from 85 it uses the care without asking. A guess about the user's time is asked once at any score from 50 and never used unasked, since only the user's yes lets time hold work back (`levelOf`, `TIME_ASKS` in `cares/level.ts`).
- The user is the authority. Yes or "most days" confirms a care whatever its score; "Not quite" puts it in their words, which then stand for it; No takes it out and keeps it out; Skip waits a day, and a month after the second skip.
- Questions come on Home and in chats, never as a pop-up, the ones whose answers would change the most first.

Code: `apps/core/src/lib/server/cares/level.ts`. The parts: `2026-11-25_what-you-care-about.md`, `2026-11-25_what-each-thing-is-about.md`, `2026-11-25_your-list-ordered-by-why.md`, `2026-11-25_ready-to-send.md`, `2026-11-25_uuli-learns-from-you.md`.
