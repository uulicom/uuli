# Every threshold has its table

Decision (2026-12-09, @joshxpierce, the durable fixes plan, "What passes with a limit" item 2): a named meaning floor moves only with its table. Each floor has a table of invented pairs, each labelled match or no match, under `apps/core/test/floors/`, with the floor's value and its result at that value recorded beside it. `apps/core/test/floors.calibration.test.ts` scores every table with the bundled English model and reports, per floor, the matches it misses and the non-matches it lets through. A privacy floor may move only toward holding more, unless its table shows no held pair is lost.

Why: floors were set on one tester's case ("measured on eval 11's chips", "eval 13's case"), and the next case moved them again. A table of the same thing said again, in another language, with typos, about the same person but another thing, and about a nearby topic shows what a value costs on every kind at once.

What holds:

1. **One table per comparison.** A table names what is compared (`a`, `b`) and how the floor's code embeds them (`compare`: both stored text, a question against stored text, or the related-word margin against "something"). Two floors that compare the same things share a table. Every table has each of the five kinds of pair, and every pair is invented (rule 7).
2. **The test fails when:**
   - a privacy floor no longer holds a pair its table lists under `held`, whatever else was recorded;
   - a floor's value in its file is not the value its table recorded;
   - the result at that value is not the result recorded (a model change shows here too);
   - a constant the scoring reads (`NEAR_MARGIN`) changed.
3. **To change a floor:** change it, run the test file, and record the value and the result it prints, in the same change. Taking a pair out of a privacy floor's `held` list is a ruling for the owner, never a fix.
4. **A floor's comment names its table,** never a tester's case.
5. **A score shortlists; it decides alone only where its table shows it can.** Where a floor acts on its own and its table shows it wrong in a way that matters, it either gets a value the table supports or becomes a shortlist that an id, the AI in the turn or the user's tap confirms.

The tables on 2026-12-09, bge-small-en (matches missed; non-matches let through):

| Floor                                     | Value          | Table          | Missed         | Let through    | What crossing it does                                               |
| ----------------------------------------- | -------------- | -------------- | -------------- | -------------- | ------------------------------------------------------------------- |
| `SAME_ITEM`                               | 0.87           | same-item      | 5 of 12        | 2 of 8         | offers Join; in one answer, a note and its Listed line are one task |
| `CANDIDATE_FLOOR`                         | 0.55           | candidates     | 4 of 12        | 5 of 7         | gives the AI a line its note may name                               |
| `MEANING_GUARD` (privacy)                 | 0.66           | rule-sentence  | 7 of 12        | 5 of 10        | a sentence surely says a rule's thing                               |
| `RULE_UNSURE` (privacy)                   | 0.60, was 0.63 | rule-sentence  | 2 of 12, was 4 | 7 of 10, was 7 | a sentence is marked, with an anchor word                           |
| `THING_SURE` (privacy)                    | 0.80, was 0.86 | thing-sentence | 4 of 12, was 7 | 0 of 11, was 0 | a sentence surely says one of the rule's things                     |
| `THING_UNSURE` (privacy)                  | 0.78           | thing-sentence | 3 of 12        | 0 of 11        | a sentence is marked, with an anchor word                           |
| `TITLE_NEAR` (privacy)                    | 0.62           | rule-title     | 7 of 13        | 5 of 8         | a title is one of the rule's things                                 |
| `MEANING_GUARD` as `THING_NEAR` (privacy) | 0.66           | rule-title     | 8 of 13        | 4 of 8         | a passage is one of the rule's things                               |
| `TOPIC_GUARD` (privacy)                   | 0.62           | topic-rule     | 2 of 11        | 1 of 8         | a topic is one of the rule's things: hidden or never stored         |
| `NEAR_NAME` with `NEAR_MARGIN` (privacy)  | 0.67, 0.05     | near-name      | 8 of 14        | 1 of 8         | a name joins a rule's related words                                 |
| `SAME_THING` (privacy, holds more higher) | 0.88, was 0.86 | same-rule      | 6 of 11, was 5 | 0 of 13, was 0 | a new rule is saved onto an existing one                            |

Changed with their tables: `THING_SURE` 0.86 to 0.80 (no different sentence scored over 0.71); `RULE_UNSURE` 0.63 to 0.60 (it only marks, and only beside one of the rule's own words); `SAME_THING` 0.86 to 0.88 (no wrong merge at either value, but different things sat 0.009 under 0.86, and a wrong merge leaves the new rule's words unheld). All three hold more.

Deciding alone, and wrong on their tables in a way no value fixes (all now fixed):

- `MOVED_FLOOR`: every unrelated message in its table passed (7 of 7), and a match in German scored under any unrelated one. Done: gone; a message moves an event only through a list item linked to it by id (`2026-12-09_a-match-is-an-id-the-ai-named.md`).
- `SAME_ITEM`, when `remember` answered a same-day add with the item near it: "Book a hotel in Porto" scored 0.91 against "Book flights to Porto", over three real matches, and the new item was lost. Done: meaning no longer joins on its own; only the same words do, and the same job in other words is offered with Join (`2026-12-09_your-list-item-has-one-state.md`, part 9).
- `PAIR_FLOOR`: "Send Leona the invoice" scored 0.89 against "Call with Leona". Done: gone; an item and an event pair by the same title only.

Gone with their tables (`2026-12-09_a-match-is-an-id-the-ai-named.md`): `STILL_RIGHT_FLOOR`, `MOVED_FLOOR`, `PAIR_FLOOR`, `PICK_FLOOR`, `SAID_AGAIN`, `SAME_THOUGHT`, `SAME_FINDING_MEANING`. Left as a shortlist the AI confirms: `CANDIDATE_FLOOR` (the AI names a line).

Not yet tabled: `HELD_NEAR`, `TOPIC_MATCH`, `SAME_NOTE` (in `live/list.ts`), `SAME_TOPIC`, `OWN_NEAR`, recall's `RELEVANT`, and the related-word shares in `gate/related.ts` (`MIN_BESIDE`, `SHARE`, `PLAIN_SHARE`, `TOPIC_HELD`, `KIND_SHARE`), which count the user's own text and are not pairs. The scores are on the English model's scale; the multilingual model's are mapped onto it (`calibration.ts`) and are not measured here.

Code: `apps/core/test/floors/`, `apps/core/test/floors.calibration.test.ts`; the floors in `truth/candidates.ts`, `watch/keepers.ts`, `gate/going-out.ts`, `gate/related.ts`, `gate/rules.ts` and `meaning.ts`.
