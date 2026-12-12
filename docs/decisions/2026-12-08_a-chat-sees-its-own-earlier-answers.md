# A chat sees its own earlier answers

Decision (2026-12-08, @joshxpierce, round 11): every turn of the chat goes to its AI. A rule that holds part of an earlier turn holds only that sentence, as a stand-in; it never takes the whole turn away. The AI is told the turns are this chat and that a piece it wrote there is its own to change.

Why: in eval 9, Marcus asked Uuli to fix the note to Tomasz it had written just above, and Ray asked for the Karen message one turn later. Uuli said "I can't see the chat where I wrote that". The earlier answer had named the thing their new rule covers ("the payroll login thing", the Pension Credit), so the gate held that answer as one line and the AI got none of it. The rule for quotes it cannot find then told it to say it could not see "that other chat".

## Cause

- The conversation went to the gate as one line per turn (`ask.ts`, since the one gate on 2026-11-27). One held phrase dropped the whole turn, silently.
- It began to bite with round 10: a privacy ask now saves its rule in the same chat, rules hold by meaning, and the stand-ins put the real words back into the saved answer, so the next turn's gate held that answer whole. The rule for quotes from other chats (2026-12-06, `2026-12-06_a-chat-says-only-what-the-list-shows.md`) turned the gap into "I can't see the chat". No eval before eval 9 shows it in one chat.

## What changed

1. The conversation is judged line by line (`chat/history.ts`, `conversationPart`). A held line is judged again sentence by sentence: a held sentence becomes a stand-in (`Gate.standIn`, kind note) in its place, and the rest of the line goes as written. When no single sentence is held, the whole line is one stand-in. The user's own lines are judged as theirs, by their own rules only.
2. Lines shown as stand-ins are set aside from the held line, as every stand-in is: the answer's "held" count does not count them again.
3. The chat and draft prompts say every turn under "The conversation so far" is this chat, and that a piece Uuli wrote there is its own to quote, cut and rewrite, never to ask the user to paste (`EARLIER_ANSWERS_RULE`). "I cannot see that other chat" is said only when the quote is in none of the turns.
4. Uuli's earlier words are still not a source of facts.

Code: `apps/core/src/lib/server/chat/history.ts`, `ask.ts`. Tests: `apps/core/test/chat-context.test.ts`.
