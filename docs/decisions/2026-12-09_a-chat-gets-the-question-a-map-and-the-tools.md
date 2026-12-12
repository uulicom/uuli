# A chat gets the question, a map and the tools

Decision (2026-12-09, @joshxpierce, round 2 durable fixes, LT): a chat question whose AI has Uuli's read tools is not sent what code guesses might matter. It gets the conversation, the question, a small core, a map of what Uuli keeps, and the tools. It looks up the rest.

What holds:

1. **The core, every turn.** Today's date and time, the calendar of days ahead, their time zone (left out when where they live is kept from their AI), what they told Uuli, the People page's lines as they wrote them, the lines the last answer cited (the working set) and a day they pinned the chat to. Nothing in it is chosen by reading the question.
2. **The map.** Each kind of text Uuli keeps, with how many, from which day to which, and the tool that reads it; their open list items, the days noted and the app time it has, as counts and days; the switches that are off; and the categories kept from their AI, by name only. Built from counts and dates, never from a word of what is kept (`live/map.ts`).
3. **The tools, not context.** The list (`list_items`), any dates (`read_calendar`), a day gone by (`read_day`), app time (`app_time`), what Uuli keeps word for word (`search_memory`, `read_text`), messages, mail, files and history. Each answer passes the tool's gate and is counted in the ledger before it leaves, as every read is. Lines leave only when the AI asks.
4. **Gone from the chat's first call:** the list, Coming up, today's day and app time, the nearest memory and passages, Uuli's beliefs, topics, ranked items, what matters to them, their buckets, other chats' lines, the moment model's correction lookup, and the rules that explain those sections (`LAYOUT_RULE`, `PLAN_RULE`, the bucket rule). One short layout rule takes their place.
5. **Stored reads and the fallback (2026-12-10, @joshxpierce).** A real chat registers tools to read stored evidence even when live file access is off or an older profile has no file-access choice. It gets the same small core and map; only the available tools are named. A passage, file or earlier chat reaches the agent when it asks for it. Questions outside a chat, the panel, Make something, Get it ready and the reveal retain their existing context paths. A piece to write in a chat is a lean turn too: the AI looks up how they write to that person (`2026-12-09_a-piece-is-what-the-ai-declared.md`).

Why: after step 1 a chat's first call was about 41,000 characters, most of it code's guess at what the question needs, and a guess misses the next way of asking. The AI reads the question and already has the tools.

On the 343 invented-persona prompts the first call's median went from 41,074 to 21,352 characters.

Code: `apps/core/src/lib/server/ask.ts` (`lean`, `leanSystem`, `lookupRule`, `LEAN_LAYOUT_RULE`), `recall/index.ts` (`core`), `live/map.ts` (`storedMap`). Test: `apps/core/test/lean-turn.test.ts`.
