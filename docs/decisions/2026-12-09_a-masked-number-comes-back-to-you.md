# A masked number comes back to you

Decision (2026-12-09, @joshxpierce, round 2 part two, Shape M and owner's decision 2): in someone else's words on their way to an AI, Uuli masks only codes, runs of 8 or more digits, and links. Each mask is a stand-in token of that call, and the answer puts the real words back on the person's own screen. A mask never shows to the person as a bare "[number]".

Why: a six-digit amount ("400 000") was masked as "[number]". The AI was never told what that meant, quoted it back, and the saved answer carried it on. Names already had a way back (stand-ins); numbers and links had none.

## What holds

1. **What is masked.** A code the funnel's own checks call a sign-in or access code (`looksLikeOneTimeCode`, `looksLikeAccessCode`, `looksSecret`, unchanged), any run of 8 or more digits that is not a date (cards, accounts, phone numbers), and any link. A run whose digit groups are split by one space or dash ("537 514", "537-514") is judged as one run, so a code in any common format is masked. An amount, a time, a date or a short number reaches the AI as written.
2. **A mask is a stand-in.** The AI reads `[private number P3-QXKV]` and the stand-in rule it already reads. Nothing more leaves than before: the real words stay on the Mac, mapped to the token for that call.
3. **Who sees the real words.** A number: every reader, on screen and in a draft. A code or a link: only the user's own screen; a piece for someone else says "a code" or "a link". No token ever shows: what is left is ended as neutral words.
4. **Never back by way of an answer.** Uuli's own earlier answers in a chat's conversation are masked again before the next turn's request (codes and long numbers; their links stay, since the user saw them and reading a page needs its address).
5. **The MCP server has no way back.** Its answers are read in the user's own AI, so a mask there says only its kind: "[number kept on this Mac]".

Amends: the "Less goes in" line of `2026-11-25_your-ai-reads-their-words-fenced-and-closes-with-undo.md`.

Code: `apps/core/src/lib/server/their-words.ts` (`maskRuns`, `scrubWords`), `gate/index.ts` (`Gate.mask`), `gate/stand-ins.ts` (`shownTo`), `chat/history.ts` (`conversationPart`). Tests: `apps/core/test/number-mask.property.test.ts`.
