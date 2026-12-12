# Private chat titles

Decision (2026-12-08, @joshxpierce, round 11): a private chat shows as "Private chat, 7 Dec" in the sidebar and every list, with no last line. Its real title shows only inside the chat. Any chat can be made private, or shown again, from its menu.

Why: in eval 9, Priya kept a surprise for Sam private, and the sidebar still read "Something private: I am planning a surprise for…" for anyone at her screen.

- A chat is private when the user marked it so (`chats.title_private` true), or, unless they chose "Show title" (false), when a rule tool call in it made a privacy rule. Its words are never read for it. (Amended 2026-12-09: a rule no longer covers anything on the user's screens; this chat flag is the one that stays, `2026-12-09_rules-are-topics-your-ai-applies.md`.)
- "Make private" and "Show title" are on the chat's menu in the sidebar, with Undo, which puts back the earlier choice (null lets the rules decide again).
- Search still finds a private chat for the person who had it, with only its neutral title until the chat is opened (`2026-12-08_one-search-finds-what-uuli-has.md`).
- Lists are the sidebar, the chat list's search, ⌘K, What Uuli changed and the receipts on What you told Uuli. The chat's own header shows its title with a lock.
- The title and lines stay as they are in memory: this changes what a list shows, not what Uuli keeps.

Schema: `chats.title_private boolean`, null by default. Code: `apps/core/src/lib/server/chat-privacy.ts`, `routes/api/chats`, `lib/shell/ChatList.svelte`. Tests: `apps/core/test/private-chats-and-changes.test.ts`.
