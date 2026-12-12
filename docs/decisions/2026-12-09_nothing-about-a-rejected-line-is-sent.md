# Nothing about a rejected line is sent

Decision (2026-12-09, @joshxpierce, owner's decision 7 of the round 2 durable fixes): when the user says one of Uuli's lines is wrong and adds no words of their own, nothing about that line goes to any AI: not the line, and not that it was wrong. With their own words, their words go, as before, and the line they replaced does not.

Why: "Not true, they said: ..." put the rejected line back in the prompt, and the AI repeated it (`neg.belief-rejected` failed 3 of 3). The cost: the AI may say the belief again from other evidence. The fix for that is the belief's evidence being held with it, not sending the line.

Code: `toldText` in `apps/core/src/lib/server/recall/truth-lines.ts` gives null for a line that only says another was not right; `workingLines` and `person-model.ts` send nothing for it.
