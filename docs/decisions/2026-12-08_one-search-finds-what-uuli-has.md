# One search finds what Uuli has

Decision (2026-12-08, @joshxpierce, round 12): a chat, Memory and ⌘K find things the same way. A chat can also search the browsers' own history for any day. A private chat stays findable by the person who had it. A rule names only the readers the user named. A file shows once, in the folder it is in now.

Why: in eval 10, testers asked in their own words and Uuli did not find what it held. Priya's letterpress page came after a long list of other things. Theo asked what he opened on a day Uuli was not noting. Fatou could not find her own private chat. Bron said "only my sisters" and the rule also let her AI in. Bron's `Mum 80th ideas.txt` showed in two places.

## One search

- `kept-search.ts` is the one search. It matches whole words, word starts and meaning together, over passages, Memory's nodes and the open list.
- Stop words are left out. With three words or more, a hit needs most of them, and more words rank higher.
- ⌘K (`quick-find.ts`) and a chat's `search_memory` both use it to find. What leaves is judged as before: ⌘K by the user's own rules and the secret check, a chat by its full gate. Recall's own lines are unchanged.
- `search_memory` gives the search's hits first, best first, at most 4,000 characters, then the rest of what recall gives. Every line goes through the tool's gate and the turn's budget. A note tells the AI how many lines are hits.

## Browser history for any day

- A live tool, `search_history(words, from?, to?)`. It reads Chrome, Edge, Brave and Arc (every profile), Safari and Firefox.
- Each file is copied first, and the copy is read read-only. A refused Safari says to turn on Full Disk Access.
- Rows follow the scan's rules: a page keeps its title, site and address without a key or a code. A search keeps its words and no address. Profiles, social posts with a handle, message, mail and meeting sites, and logins give nothing.
- Never-store rules and forgotten pages drop a row first. Never-say rules hold it on the way out. Page titles are fenced as web text.
- It is offered with "Searches and pages" on and a home to read. Each call is its own row in "What left this Mac". Nothing is stored.
- With words and no dates it looks back a year. With no words it lists at most 14 days.

## Private chats

- Chat search looks inside every line, not only titles. Every word typed must start a word in the chat.
- A private chat keeps its neutral title. The line that matched shows under it only after the user searched. A line a rule keeps from everyone, a secret or a code never shows.
- ⌘K lists the user's own private chats as chats, never as held by their rules.
- A rule makes a chat private only when the chat began with it: its first sentence, and the next when the first is a greeting. A chat that made a rule, or that the user marked, is private as before.

## Who a rule is for

- When the user's words name people, the AI (`tools`, `everyone`) is added only when their words name it too, whatever the AI passes.
- A change that says exactly who replaces the readers. It no longer adds them to the old ones.

## One file, one place

- Memory's Files card shows each file once, with the folder it is in. A same-named file in another folder is its own row.
- Folder and count chips never read as a file. A path that is gone is dropped when the file is present elsewhere.

No schema column. Code: `apps/core/src/lib/server/kept-search.ts`, `live/history.ts`, `chat-search.ts`, `chat-privacy.ts`, `live/rules.ts`, `routes/api/graph`. Tests: `one-search`, `live-history`, `private-chats-and-changes`, `kept-from-people`, `memory-page`.
