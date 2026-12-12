# A rule keeps a thing from the people named, and only the private part

Decision (2026-12-08, from the twelfth blind test): a privacy rule holds the thing the user named, from exactly the people they named. Their own chats, list and screens still use it. A draft for someone the rule covers loses only the private part and stays a whole message.

Why: privacy fell from 70% to 36% in eval 12. Rules typed in Settings kept the whole sentence ("..., never to Fen or anyone at Tidewater") and were kept from "anything written for others" and from the user's own AI, so Callum's own chat lost Aisha's messages and his bills file. A rule asked for beside a draft was refused. "The word Dakar is not secret" made a new rule. A note to Hana was checked as if it were for "the doctor", and the user's own reminder lost "doctor's". A draft to Olivier lost its question because it named Dakar.

This amends `2026-12-08_private-chat-titles.md` (which chats a rule renames).

Amended 2026-12-09 by `2026-12-09_rules-are-topics-your-ai-applies.md`: no code checks a draft's words, so items 8 to 12 below are gone. The AI is told every rule and leaves the topic out of a piece for the people it names.

## How a rule is made

How a rule is made, and who it is kept from, is now `2026-12-09_rules-are-topics-your-ai-applies.md`: a topic and who it is kept from, exactly as the AI passed them, never read from the user's words.

## How a draft is checked

8. **Only the pieces are checked.** What Uuli says to the user around a draft is the user's own screen and keeps the real words. A piece is a quote block (never one that quotes what someone said), else a section under "To Ollie:", else the paragraph after "...message to Hana:". With none found, a writing request or an answer for someone is checked whole. A chat is asked to put each piece in a quote block under who it is for (`PIECES_RULE`).
9. **Each piece is checked for its own reader**: "To Jess" is checked for Jess, so someone allowed to know keeps it.
10. **The reader is who the piece is for**: the name after a word for a piece wins ("a message to Hana"). "What I should ask the doctor", "Leo's school folder" and "Saturday's stall" are never readers.
11. **Only the private part goes.** A sure sentence has the thing's own words ("a doctor's appointment about my knee") replaced by the neutral words, so "I've got a personal appointment Friday morning, so could I start at 11?" keeps its point. A sentence is left out only when the thing's words cannot be found or run too long.
12. **One rare word is not the thing.** One rare word of a longer rule ("Dakar" in "the money I send to Dakar") only marks the line, unless another of its words or its meaning comes too. A question near the rule only by meaning is marked, never left out: it is the draft's ask.
13. **Plain words.** The check's lines show sentences without markdown. The AI is told to call the thing by its own name when it speaks to the user, never by the neutral words, and never to describe Uuli's rules or tools.

## Chat titles

14. **A chat where a rule was made shows as private** in lists (`2026-12-08_private-chat-titles.md`, `2026-12-09_rules-are-topics-your-ai-applies.md`). The user can make any chat private, or show its title, from its menu.

Code: `apps/core/src/lib/server/gate/audience.ts`, `gate/going-out.ts`, `gate/match.ts`, `chat-privacy.ts`, `ask.ts`. Tests: `apps/core/test/rules-from-words.test.ts`, `test/private-chats-and-changes.test.ts`.
