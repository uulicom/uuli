# Your list stays live, not an inbox

Decision (2026-11-20, @joshxpierce):

- Three sections in the order the user acts: Waiting on you, You're on it by due date, Dates ahead. Every card shows what they asked and what the user said. "I'll do it" takes an ask on, with a due choice.
- Change… on every card: the user says what changed in plain words.
- A deadline said as a time of day ("end of day", "EOD", "by 5") sets the time, and the user's yes merges into the open ask as one item.
- A reply takes an ask on only if it answers it: an inline reply first, else the last thing someone else said must be the ask, else a full promise about the same thing. "That wasn't about this" unlinks it for good. A reply the rules cannot place goes to the user's AI only with sorting on.
- Messages are judged once, when first read.
- Catch-up keeps loose ends from the day before noting began, and older messages only as dates still ahead, enforced after the AI sorter too. It shows them apart, with a way to clear them. Asks older than a week fold away.

Why: "yep, agreed" to someone else once took on Dana's ask, and the sorter relabelled an old message as an ask. A list full of old chores stops being read.

Code: `apps/core/src/lib/server/watch/keepers.ts`, `extract.ts`, `edit.ts`.
