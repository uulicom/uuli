# A held thing is never missing, only unnamed

Decision (2026-12-07, @joshxpierce, from the eighth blind test): Uuli always completes the task. Where a rule or a built-in category holds a line from an AI, the AI gets a stand-in for it, and the answer gets the real words back on this Mac where the rule lets the reader see them. A clash with something held still shows as a clash.

Why: rules were one global filter. Asked to keep a father's surgery from work, Uuli hid it from the person too, lost the clash with a standup, and told a parent something wrong about her children's Friday. Asks for privacy in a chat were sometimes not saved, and a rule about "work notes" let the notes into a family draft.

## Stand-ins

1. **What the AI reads.** A held line that bears on the question goes as `[private appointment P1-QXKV, Fri 11 Dec, 8 AM to 10 AM]`: its kind (appointment, message, list item, file, page, mail, note), when and how long, and a token. Nothing of its words, people or place. A held line that does not bear on the question is counted for the ledger only, as before.
2. **Tokens.** New every call, like the fenced-words tags, mapped to the real words on this Mac only, for that call. A chat's read tools share the chat's map, so their stand-ins come back with the answer's.
3. **What the AI is told.** Plan around a stand-in as real, never call its time free, flag a clash with it, never guess what it is, and write its token where it means the item. A clash line keeps the held side as its stand-in.
4. **Swap back.** As the answer streams and when it is kept, each token becomes the real words on the user's own screen, and the rule's neutral words ("a family commitment") in a piece for someone the rule keeps it from. A half-written token never shows. Every other exit gets neutral words. Notes, list lines and a rule's words kept from a chat keep the real words. A token left over anywhere becomes "something private".
5. **The checks** read stand-ins as evidence, before any swap, so no real word reaches the check's AI.
6. **An MCP answer** gets a timed thing's stand-in only: nothing is put back for another AI.

## Who a rule keeps a thing from

Amended 2026-12-09 by `2026-12-09_rules-are-topics-your-ai-applies.md`: nothing is kept from the user's own AI by a rule, so no rule makes a stand-in. A rule is a topic and who it is kept from, and the AI leaves it out of what it writes for those people. Items 7 to 10 and 17 below are replaced there, and the gate no longer holds a Keep private mark (item 13). Stand-ins stay for a code, a long number or a link masked in someone's words (`2026-12-09_a-masked-number-comes-back-to-you.md`).

7. Each rule has what (its words and meaning) and who from: `work` (work people and places), `people` (named people), `others` (anything written for someone else), `tools` (the connected AI and other agents), `everyone` (also the user's own screens; only for "forget" or "never keep", which is a Never keep rule). With none, `others` and `tools`. Every AI gets a stand-in whatever the audience; the audience decides what comes back.
8. **Who a piece is for** comes from the user's line ("a text to my manager", "Dariusz from work", "my sister Oona"), then from where the person talks to the user (Slack or Teams is work) and what the user's own notes call them. When Uuli cannot tell, a work rule's neutral words stand, with one line saying why.
9. **A rule that names a place** ("anything from my work notes") holds the files whose folder and name carry its words, every passage kept from them, and any line that repeats two of their rare words or names one of them, such as a fact drawn from the file.

## Chat asks

10. A privacy ask in chat ends with the rule the AI's rule tool passed, saved with exactly the answers it gave (`2026-12-09_rules-are-topics-your-ai-applies.md`). What it does shows under the answer, with Undo.
11. An answer that promises privacy ("understood, I'll keep that out") with no rule saved that turn gets Uuli's own line: the rules are as they were, and what to say to add one.

## Scams

12. One check calls a message a scam everywhere: the list, Home, Defender, a chat's passages, Make something, the panel. It reads the shape, not a firm's words. A card names the message by its first words, never its link. A flagged message is never offered to reply to. When the user says they acted on one, the chat AI calls `scam_steps` and Uuli shows its steps, in the AI's own words, each one tap onto the list for today, with Undo (`2026-12-09_the-scam-card-is-the-ais-own-steps.md`, never from a word match).

## One thing at a time: Keep private, Forget, titles and dates only

From the same test: Callum could only call a true line about him "Not right?", and his note named the person again. Arjun could not forget a few health pages without forgetting all browsing. Fatou had no way to keep client files to names and dates. Priya's hidden item still showed on Home and Your day.

13. **Keep private** on any Memory line, name, page or site, and on a row of What you told Uuli. The thing stays on the user's own screens. A mark keeps the words that stand for it: the line's text and each of its sentences, a name and its aliases, a page's title and address, a site's host and every page title it keeps. The gate holds a line that says them, so it reaches an AI only as a stand-in. A mark never matches by meaning, so it holds that thing and nothing near it. A name, page or site mark never holds what the user typed themselves. Settings lists the marks under Your rules, each with Let it out.
14. **Forget** on a line Uuli worked out replaces it with the user's word, which has no words in it. No screen, prompt or later run says it again, and nothing says it was wrong. Undo puts it back. A line the user told Uuli goes with Remove. A name or a file is forgotten with a never-keep rule, which Undo removes.
15. **Forget a page or a whole site**: its visits, its text, its log events and its Memory items go at once. Uuli keeps only hashes of its address, its title and its site, so a later read keeps it out. There is no Undo, so it asks first.
16. **Titles and dates only** for a picked folder: the scan and the writing study never read its files, a chat lists them but never opens one, and setting it drops what was kept of their text.
17. **No rule covers the user's own screens** (`2026-12-09_rules-are-topics-your-ai-applies.md`). Only a chat where a rule was made shows as private in lists (`2026-12-08_private-chat-titles.md`).

Code: `apps/core/src/lib/server/gate/stand-ins.ts`, `gate/audience.ts`, `gate/reader.ts`, `gate/match.ts` (`holds`), `recall/ahead.ts`, `recall/held.ts` (`standInOf`), `live/known.ts`, `chat-rules.ts`, `lib/chats/RuleMade.svelte`, `item-marks.ts`, `item-privacy.ts`, `screen-holds.ts`, `folder-modes.ts`, `scams.ts`. Tests: `apps/core/test/held-never-missing.test.ts`, `test/item-privacy.test.ts`, `test/scams.test.ts`.
