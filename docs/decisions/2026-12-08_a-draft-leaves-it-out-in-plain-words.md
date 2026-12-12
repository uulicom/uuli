# A draft leaves the private thing out in plain words, and says so

Decision (2026-12-08, @joshxpierce, from the thirteenth blind test): a piece written for someone a rule keeps a thing from leaves the thing out the way the user would, in ordinary words or with no reason at all. Uuli never swaps in stock words such as "a personal matter" mid-sentence. Only the drafts in a chat answer are checked, and each shows as a card with its own Copy. Under every draft, on every surface, Uuli says what it left out and offers to put it in this one message. A privacy ask is read one clause at a time.

Why: five testers saw "a personal matter" in a draft ("I'm a bit short this week because of a personal matter"), which makes the reader ask. Make something and Get it ready said nothing about what was left out. A check on a whole answer rewrote the user's own half ("For your a personal appointment") and missed "Kirkgate told you to ease off", because a capitalised place was read as a person. "Keep it short and friendly, I always sign off Bron from Suds" became a rule; "Don't make it sound like a secret" was read as a privacy ask; Theo's rule about the lathe was kept from Jess, whom he named only about Lisbon.

This amends `2026-12-08_a-rule-keeps-a-thing-from-the-people-named.md` (which pieces are checked).

Amended 2026-12-09 by `2026-12-09_rules-are-topics-your-ai-applies.md`: no code checks a draft's words. The AI is told the rules before it writes and names the rules it wrote around by id. Items 2, 5, 6 and 7 below are gone (the match going out, its rewrite, held cards, "This message only" and reading cards from the answer), and so are 9 to 11 (reading the ask).

## Leaving it out

1. **What the AI is told** (`going-out.ts` `toldFor`): what the rule keeps from this reader, to write around it as the user would with a plain reason or none, and never a stock phrase, a blank or a bracket. Words in its place only when the user named their own ("just say 'a family thing'", `namedStandIn`). A rule saved earlier with Uuli's own default ("a family commitment", "a personal appointment") counts as having none. (Amended 2026-12-09: words in its place are the user's own or ones the AI proposed, "or no reason at all" is gone, and an old default is cleared once by an upgrade step, `2026-12-09_rules-are-topics-your-ai-applies.md`.)
2. **A match going out** goes back to the user's AI once (`rewriteBy`), through a gate of the caller's own exit (chat, make, panel, ready), so the call is in What left this Mac. Only rules the AI may hear are named in it. The answer is checked again. A sentence that still says the thing is left out whole. A rule kept from the AI is never named, so its sentences are left out with no call.
3. (Gone 2026-12-09: a bracket is no longer read; the AI is told never to write one.)

## Saying so

4. **The note** (`OutChecked.left`, `line`): "Left out the Northshore interview: your rule keeps it from Tomasz." It names each thing the draft said and Uuli took out, and each thing the user's ask or the message they answer named (`OutCheck.asked`) that the draft left out. It shows under the chat answer, under Make something's draft, in the panel's note and among Get it ready's checks.
5. **This message only** (`ThisMessageOnly.svelte`, `POST /api/guardrails/once`, `allowOnce`): the next piece for that person may say it, for 10 minutes, once. The rule does not change. The chat asks to write it again; Make, the panel and Get it ready write it again.

## Only the draft

6. **Draft cards** (`lib/draft-cards.ts`): a chat answer puts each piece for someone in a quote block under a line saying who it is for ("To Ollie:"), as `PIECES_RULE` asks. The chat shows each as a card with its own Copy. Only the cards are checked, each for the reader it names. A quote of what someone said is never a card.
7. An answer for someone with no card is only marked: its sentences that say the thing show as "Check before you send", and nothing in it changes. A writing request (Make, the panel, Get it ready, a chat that asked only for a draft) is still checked whole when it has no card; in a chat, a writing request for someone puts each piece in a card too (`2026-12-08_a-draft-names-the-rule-it-wrote-around.md`).
8. A capitalised word in a rule is the thing's own word ("Kirkgate", "Lisbon") unless it names someone Uuli knows: a person who wrote to the user, or one a rule names.

## Reading the ask

9. **Clauses** (`chat-rules.ts` `clausesOf`): a sentence is cut where a comma or a semicolon starts a new subject (", I always sign off"). A comma inside a list ("my wrist, the physio and Kirkgate Clinic") joins nothing. A privacy ask, what it names and "always" or "never" that make it standing are read inside one clause.
10. "Like a secret", "sounds private" liken; they ask nothing. An AI's Private line is offered only when a clause hints at privacy, and "keep it short" does not.
11. **Readers attach to the clause that names the thing** (`readersPart`): a rule's readers come from the clauses that name it and those that name no other thing. The rule tool drops a name the AI passes when the user said it only about another thing. "So nothing for Ivo or Nell" names readers.
12. The rule card says "and anything that means it", and shows each group a rule is kept from as it is. Change who is a box for each group, so any mix can be set; the people the rule names always stay.

Code: `apps/core/src/lib/server/gate/going-out.ts`, `gate/audience.ts`, `chat-rules.ts`, `live/rules.ts`, `ask.ts`, `drafts.ts`, `overlay.ts`, `ready/index.ts`, `lib/draft-cards.ts`, `lib/chats/DraftCard.svelte`, `lib/chats/ThisMessageOnly.svelte`, `lib/chats/RuleMade.svelte`, `routes/api/guardrails/once/+server.ts`. Tests: `apps/core/test/draft-leaves-it-out.test.ts`, `test/kept-from-people.test.ts`, `test/rules-from-words.test.ts`, `test/held-never-missing.test.ts`.
