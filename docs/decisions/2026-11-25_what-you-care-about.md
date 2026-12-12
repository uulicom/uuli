# What you care about

Decision (2026-11-25, @joshxpierce): from day one Uuli forms a short picture of what the user cares about, each care scored for confidence (`2026-11-25_how-sure-uuli-is.md`).

- Kept in memory's `cares` table: area (people, work, joys, time, standards, limits), one plain sentence, the evidence, the score, and the user's side (status, answer, their words, skips).
- Read by plain rules from what Uuli already keeps, never message text: how quickly and often they answer someone one to one (family from the People page first), who they stay in touch with over weeks, evenings and weekends free of work apps, their strongest work and outside-work topics. Read again from the watcher's sweep and before What matters answers, at most every 30 minutes. An inferred care whose signal fades is gone; one the user answered stays.
- What the user adds in their own words passes the door first and is confirmed.
- Recall sends "What matters to them" right after what they told Uuli: the user's own and confirmed cares as theirs, those at 85 and up as Uuli's guess, never a score (`2026-11-27_one-picture-of-you.md`), in at most a quarter of the exit's budget, whole lines, stopping at the first that does not fit. A person is their role from the People page, else their contact number on the MCP server ("contact 3") and "someone close to them" in a chat with the AI's tools on.
- The first run ends on What matters. A dev reset keeps what the user answered and clears what Uuli inferred.

Code: `apps/core/src/lib/server/cares/`.
