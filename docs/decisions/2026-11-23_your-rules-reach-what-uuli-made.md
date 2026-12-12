# Your rules reach what Uuli made from your Mac: topics, their sites and beliefs

Decision (2026-11-23, @nickd-ai): a never-say or never-store rule holds for what Uuli built from the data, not only for the data. A rule's reach is worked out from the rules as they are now, so one saved later still holds.

1. **A rule matches inside an address, handle or tag.** In a token that is not prose (an @, #, _, / or digit, or a dot between letters: `lidobristol.com`, `@lidofan`, `#futsal5`) a rule word counts at the start or end of a run of letters and digits, and one of five letters or more anywhere. A topic's keywords are judged as such tokens, so "futsal" holds the keyword "pdxfutsal" and its topic. Prose keeps whole-word matching: "class" keeps "a classic film". Code: `ruleMatches` in `packages/funnel/src/guard.ts`.
2. **A hidden topic hides its sites.** A topic a never-say rule means is kept as a hidden node, and its pages' sites are hidden with it. `applyRules` judges topics and sites again whenever the rules change.
3. **A never-store topic is never stored.** The topic stage runs before the door, so its sites never reach the log. Its topic beliefs are deleted with it. A topic belief whose topic the rules now hide is not sent to the AI.
4. **An ended belief goes out only for a question about time or change** (a window of time, or a word such as "stopped", "used to", "changed"). Any other question hears only what Uuli holds now.
5. **A never-store rule deletes the beliefs it names**, of any status and by any writer, the user's own words and corrections too. Settings says how many went. No writer stores such a belief afterwards.
6. **Switching a source off changes no belief.** What was read stays until the user presses Forget.
7. **Only the user takes a belief out of corrected**, with "Reopen" (`setBeliefStatus`). No scan, processor or AI write does.

- **Why.** A rule that guards the item but not the topic, site or belief made from it leaves the same words reachable one step away. The reach is checked where the thing is made and again where it leaves.
- **Where.** `applyRules` in `apps/core/src/lib/server/processors/items.ts`, `topicsBeforeDoor` in `topics-stage.ts`, `purgeNeverStoredBeliefs` in `processors/beliefs.ts`, `asksAboutTime` in `recall/when.ts`.
