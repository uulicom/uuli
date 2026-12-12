# What is settled in one chat counts in every chat

Decision (2026-12-08, eval 11 gaps 3.2 and 3.23): a chat reads what the user said in their other recent chats, every line says when it was said so the newest word wins, and one message with several facts keeps each.

Amended (2026-12-09): the Mac no longer adds notes of its own for parts of a message the AI did not note. The AI calls `note` once for each thing told (`2026-12-09_what-you-tell-uuli-is-kept-in-your-words.md`). Reading other chats stands. Since 2026-12-10 every real chat looks up earlier chats on demand, including with live file access off (`2026-12-09_a-chat-gets-the-question-a-map-and-the-tools.md`).

Why: in eval 11, seven testers saw a new chat forget what an earlier one settled.

- Priya told one chat "Marco moved Ostra to Monday 10am". It was kept as something she told Uuli. A later chat still said Ostra was Friday and the calendar "hasn't been updated". The told line was in the prompt, but it said only "(today)". Marco's older message said only "Dec 3". The AI took the message as the newer one.
- Arjun chose marigold while drafting. A draft makes no Noted line, so the next chat's draft said "nothing on the flowers".
- Callum, Marcus and Ray asked about something Uuli said in another chat. The system prompt said "You see only this conversation", so Uuli said "I can't see the chat where I said that".
- Callum told three facts in one message and two were noted. Priya told four and one was lost. The rule said to skip "something the background already holds". The calendar showed his Kelvin Beans shifts, and Uuli's beliefs held her sourdough stall.

## What changed

1. **Other chats.** The initial December 8 implementation sent selected earlier lines upfront. The current chat instead uses `search_chats` and `read_chat` when earlier evidence matters. Retrieved lines identify the speaker and time; the newest word wins.
2. **The rule** (`OTHER_CHATS_RULE`). What they said, chose, agreed or changed there counts here. Their newest word wins over an older line, a message, a list item's first wording or the calendar. Uuli's words there are not a source, but it may say what it told them. It never says it cannot see another chat: when a quote is in none of the lines, Uuli cannot find where that was said just now. A draft in a chat gets the same lines and the same rule. Their lines there count as theirs in the answer check.
3. **When things were said.** A told line said within the week carries its day and time ("They told Uuli (today, 7:15 PM): ..."). Older lines keep how long ago. A message's heading carries its time ("Dec 3, 2026, 4:27 PM"). `LATEST_WORD_RULE` says that what the user told Uuli or said in a chat after a message is newer than that message, and wins.
4. **Each fact kept.** Replaced on 2026-12-09: the AI calls the `note` tool once for each thing the user told, and the Mac adds no notes of its own (`2026-12-09_what-you-tell-uuli-is-kept-in-your-words.md`).

## What stays

- Only chats send these lines, and only to an AI with no read tools. The panel, Make something, the MCP server and the eval's `chatPrompt` without a chat do not. A chat whose AI has Uuli's tools gets the core and a map instead (`2026-12-09_a-chat-gets-the-question-a-map-and-the-tools.md`): what a chat kept is in what they told Uuli and on their list, and its AI finds and opens earlier chats with its tools (`2026-12-09_a-chat-can-find-and-open-earlier-chats.md`).
- Hard rule 1 is unchanged: these lines are context for the user's question, guarded as the conversation is. Uuli's own words from another chat can quote someone's message, as its words in this chat already can.

Code: `apps/core/src/lib/server/chat/other-chats.ts`, `chat/when-said.ts`, `chat/history.ts`, `ask.ts`, `recall/truth-lines.ts` (`toldWhen`), `passages/part.ts`, `answer-rules.ts` (`LATEST_WORD_RULE`). Tests: `apps/core/test/other-chats.test.ts`.
