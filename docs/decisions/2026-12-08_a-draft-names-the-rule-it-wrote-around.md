# The note under a draft names the rule it wrote around

Decision (2026-12-08, @joshxpierce, eval 14 gap 3.10): the line under a draft names the rule that applied, and "Check before you send" marks only the draft's own lines that may say the private thing.

Amended 2026-12-09 by `2026-12-09_rules-are-topics-your-ai-applies.md` and `2026-12-09_a-piece-is-what-the-ai-declared.md`: the AI names the rules it wrote around as ids in the `draft` tool's `around`, and no code reads a draft's words. Items 1, 3 and 4 below are gone; item 2 stands with ids in place of the `Left out:` line.

Why: Fatou asked for an email to Greg with two rules on: Papa's health and Ibou's school. The note said "Left out Ibou's school stuff"; the draft had left out Papa's operation. Her own name had become a word of the school rule, so her sign-off matched it, and the rule the AI wrote around was never named. Marcus saw "Check before you send" on Uuli's note to him, not on the clean draft to Kim. Ray's text to Karen and note to Brian were both checked for Karen, and a line about paying Gary £12.50 was marked under "the £300 I'm sending Lee".

1. **Each piece a card.** A writing request for someone puts each piece in a quote block under who it is for, as a chat answer does (`PIECES_RULE`). Each card is checked for the reader it names; Uuli's notes to the user sit outside and are never checked as the piece. A writing request with no card is still checked whole.
2. **The AI names what it wrote around.** With a rule covering the reader, the AI ends with a `Left out: "<the rule's words>"` line for each rule it wrote around (`LEFT_OUT_RULE`). Uuli takes the line off (`readLeftOut`) and keeps only a rule that covers this reader and that the AI was told of (`OutCheck.leftOut`). It joins what the check found, once per rule and reader, as the "Left out" card.
3. **The user's own name is never a rule's word.** Widening never adds it (`gate/related.ts`), a rule widened earlier loses it the next time rules are applied (nothing else changes, so a word the user took off stays off), and the check going out ignores it and the reader's name in a rule's words.
4. **Meaning alone marks nothing.** A sentence near a rule only by meaning is marked "Check before you send" only when it holds one of the rule's own words, a person it names or one of its figures (`anchors` in `going-out.ts`). A sentence surely about the thing by meaning is still written around or left out.

Code: `gate/going-out.ts`, `gate/related.ts`, `ask.ts`. No new setting or schema column.
