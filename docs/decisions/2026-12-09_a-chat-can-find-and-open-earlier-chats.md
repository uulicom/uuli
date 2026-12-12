# A chat can find and open earlier chats

Decision (2026-12-09, @joshxpierce, round 2 fix wave F2): every chat is a conversation with an id. A chat's AI can search the user's earlier chats and read any one of them whole, with two read tools: `search_chats` and `read_chat`. The lean turn's map names them.

Why: eval 17, gap 3.3, six testers. The lean turn no longer sends other chats' lines, and the AI had no way to look them up. So a chat did not know what another chat settled. Arjun said in one chat that he had removed AnyDesk. A new chat told him to remove it tonight.

What holds:

1. **`search_chats(query, days?)`.** It finds lines in earlier chats by words and by meaning. Chat lines are not passages and have no stored vectors, so it reads the chats' own text on the Mac. Words go through Postgres's own text search, the same way the one search reads passages (`kept-search.ts`: a prefix per word, most of three or more). Meaning embeds the newest 400 lines with the one model, at recall's floor (`RELEVANT`). The floor only shortlists: the AI reads what comes and decides what it means. It gives at most 6 chats, newest first. Each chat comes with its id, its title as the chat list shows it, how many lines and which days, then its best 3 lines in order. Each line says who said it and when. `days` looks back only that far.
2. **`read_chat(id, from?)`.** One chat whole, in order, each line with who wrote it and when. At most 12,000 characters a call; a line over 4,000 is cut, and the note says so. When more follows, the note gives the `from` to read on with.
3. **Never the chat being answered.** Its lines are the conversation already. A deleted chat is gone, its lines with it. A failed turn never comes.
4. **Guarded like every read.** Each answer opens its tool's gate (`live:search_chats`, `live:read_chat`, the chat's policy) and writes its ledger row first, counts only. A never-say rule holds a line as it leaves. Every line goes fenced: the user's as theirs, Uuli's as something it wrote that may quote someone, so it goes as a message does (codes, long numbers and links out, held when aimed at an AI). A line that looks like a password or a one-time code never leaves, and a line whose note the user since edited or removed in Memory does not come; the note counts both. A private chat's title is never given: it is named as the chat list names it.
5. **The map.** The lean turn's map says "Earlier chats with Uuli: count, first day to last day (search_chats, read_chat)". Counts and days only.

Hard rule 1 names these lines among what a chat may draw for its question.

Code: `apps/core/src/lib/server/live/chats.ts`, `live/server.ts`, `live/map.ts`, `ai/purposes.ts`, `gate/index.ts`. Test: `apps/core/test/chat-search-tools.test.ts`.
