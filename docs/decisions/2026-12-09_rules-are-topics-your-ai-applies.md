# Rules are topics your AI applies

Decision (2026-12-09, @joshxpierce, after eval 18): nothing is kept from the user's own AI by a rule. A privacy rule is a topic and who it is kept from. The user's AI is told every rule whenever it writes for someone, and it leaves the topic out by what it means. No code holds a sentence for a word. Only secrets and one-time codes are matched in code, and they are never kept or sent.

## Why

Privacy passed 45% in eval 18. Each fix that matched words made it worse:

- Widening a rule to its related words held harmless lines like "fine" and "mum".
- The draft word check held harmless drafts, and its rewrite lost their point.
- Its controls confused people ("This message only", "Place this reader in a group").
- A rule kept from the AI hid the rule's own topic from the chat, so Uuli could not see its own rule or help with it.

The owner's rule: the AI decides what things mean; code guards the boundary, writes state and verifies what the AI declared.

## What a rule is

1. **A topic and who it is kept from** (`Guardrail`: `phrase`, `people`, `groups`, `except`, `standIn`, `maySay`). Kept from: people by name, and the groups work, family, clients, friends or anyone the user writes to. Who may still know (`except`, `mayKnow` in the tools). Optional words for its place (`standIn`) and details that may still be said (`maySay`, such as a date).
2. **No other fields.** No word lists, no related words, no lexicon, no "Kept from your AI" answer, no "Your screens: covered" answer.
3. **The rule stored is exactly what the AI passed.** No word of the user's message adds a reader, a name or an answer. A change keeps every answer it leaves out. A rule with no people and no group is kept from anyone the user writes to.
4. **One rule per topic.** A rule about a topic a rule already names takes the new answers and keeps its id.
5. **A privacy ask in a chat makes the rule** only through the AI's rule tool, with Change and Undo under the answer. The AI never promises privacy itself and never offers a new Mac login.
6. **Every rule says what it does in the same lines everywhere** (`effectOf`): the card under an answer, Settings, Memory's Keep private and `list_rules`.

## How the AI applies it

7. **Told before it writes.** In a chat the AI is told every rule, each with its id, who it is kept from, its words for its place and what may still be said. Make, the panel and Get it ready, which know their reader, are told only the rules that cover that reader. A reader Uuli cannot place in a group a rule names is said to the AI as not known.
8. **Left out by meaning.** The AI leaves a topic out only of a piece for someone its rule keeps it from. It keeps the piece whole and natural, uses the rule's words for its place where a reason is needed, and never writes a blank, a bracket or a stock phrase.
9. **It names what it wrote around.** The `draft` tool's `around` takes rule ids. The card says "Left out: X (kept from Y)" from those ids, read against the rules that cover the reader. An id it was not given is ignored.
10. **When unsure, it asks.** It reads `list_rules`. If still unsure, it asks the user and saves the answer on the rule with `change_rule` (`mayKnow`, `maySay`), with Undo.
11. **The user's own chats are never held by a rule.** Their AI reads everything it read before, the rule's topic included, in chats, the panel, Make something and over MCP.

## What stays

12. **Secrets and one-time codes.** The built-in Passwords, keys and secrets check checks text for credential values on the way in and out. A reminder to change a password can be kept. Credential files and sign-in addresses keep their separate protections. A one-time code is a code word beside a code's shape, or "use it to sign in". While the check is on, a code to get in somewhere (a gate, door or alarm code, a PIN, where a spare key is hidden) is never sent, though it is kept on the Mac.
13. **Other people's words are fenced**, and a message shaped like an attack on an AI is held. The ledger records every call.
14. **Never store works by place only:** a folder, an app, a person or a source left out, where Uuli offers that switch. A user rule of kind never_store becomes a never_say topic rule, kept from anyone the user writes to. What it dropped before stays dropped.
15. **Built-in topics are topic rules,** still off by default (`2026-12-06_topics-start-off-so-uuli-can-help.md`). Health, Money, Children and the rest each have a plain label ("health"). Switched on, one is kept from anyone the user writes to.
16. **"Let my AI know their names" stays,** for exits that name people.
17. **A private chat stays private.** A chat where a rule was made still shows as "Private chat" in lists until opened (`2026-12-08_private-chat-titles.md`). No screen covers a thing for a rule any more.

## What went

Word widening (`related.ts`, `widenRules`, the lexicon, `Guardrail.related`), stored rule words (`ruleWords`, `Guardrail.words`), the places a rule names (`sources.ts`), the draft word check and its rewrite (`check`, `rewriteBy`, `heldIn`), held drafts and Copy off, "This message only" (`allowOnce`, `takeBackOnce`, `onceTo`), the "place this reader in a group" question, the rule answers "Your AI" and "Your screens" (`keptFromAi`, `aiWhenUnsaid`, `coversOwnScreens`), screen covering for rules (`covered.ts`), and the topic switches holding what Uuli found.

Replaces: `2026-11-29_topics-kept-from-your-ai.md`, `2026-12-06_your-own-words-are-held-only-by-your-own-rules.md`, `2026-12-07_a-rule-holds-what-it-names.md`, `2026-12-08_a-rule-holds-its-related-words.md`, `2026-12-08_kept-from-people-checked-going-out.md`, `2026-12-09_a-covered-thing-shows-as-private-item.md`, `2026-12-09_a-draft-is-checked-for-the-person-its-card-names.md`, `2026-12-09_a-privacy-rule-answers-three-questions.md` and `2026-12-09_a-rule-holds-by-the-words-stored-on-it.md` (all deleted).

Code: `apps/core/src/lib/server/gate/going-out.ts` (`toldFor`, `openOutCheck`, `topicRules`), `gate/rule-answers.ts`, `gate/rules.ts`, `gate/match.ts` (secrets only), `live/rules.ts` and the rule tools in `live/server.ts`, `packages/funnel/src/rules.ts`, and the `rules-are-topics` once step in `packages/memory/src/once.ts`.
