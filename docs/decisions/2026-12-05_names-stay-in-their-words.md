# Names stay in their words

Decision (2026-12-05, @joshxpierce): Uuli never relabels a name inside someone's fenced words or a passage. "What did Sam say?" must find and show Sam's words with Sam in them. Roles ("your partner", "contact 3") go only in titles and structured fields, such as who wrote a line or who an item is from, as `2026-11-27_one-gate-on-every-way-out.md` says. This holds on every exit, with "Let my AI know their names" on or off. It replaces the part of that decision that had the gate find names inside fenced words.

Why: names are what makes the system work and feel human. A passage with its names swapped for roles cannot answer a question about a person, and reads as a different message.

Code: `apps/core/src/lib/server/gate/names.ts` and each `EXITS` row that carries passages or fenced words.
