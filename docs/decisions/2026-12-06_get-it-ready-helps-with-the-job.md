# Get it ready helps with the job

Decision (2026-12-06, @joshxpierce, from the fifth blind run): Get it ready picks what to make from the job, not from who it came from.

- A job the user does with someone else (ring the surgery, call the dentist, book a table) gets a plan: who to ring, the number when Uuli has it, and what to say. A word to the person who asked comes second, as the plan's last step.
- Only someone else still waiting on a yes or a no, with no such job in their ask, always gets a reply.
- A reply the user asked for is a reply, whatever the job: Home's "Draft a reply to Sam", typed or pressed, writes one (`writesReply`). Get it ready on its own still picks by the job, so a call keeps its plan.
- A payment note uses what the conversation says: who, how much and what for in its words, with the currency sign a chat would give. It never adds whose money it is or why.

Why: an overdue "I'll ring the surgery" drafted an apology to the asker, "Can you call the dentist?" drafted "Yes, I'll call them", one note called a friend's winnings "your share", and another said no currency was given for £18.

Why the asked reply (2026-12-07, the sixth blind run): "Draft a reply to Ade" on Home gave a five-step bake plan and "Draft a reply to Mariam" a plan for the dinner. The box never told Get it ready that a reply was asked for.

Code: `apps/core/src/lib/server/ready/index.ts`, `apps/core/src/lib/ready/lines.ts` (`JOB_WITH_OTHERS`, `owesReply`, `writesReply`).
