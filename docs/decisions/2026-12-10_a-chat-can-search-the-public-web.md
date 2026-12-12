# A chat can search the public web

Decision (2026-12-10, @joshxpierce): Claude and Codex chats can choose to search the public web by default. A question about a game or another changing fact can get a current answer with a source link.

The chat picks the public parts of what the user typed. Its AI searches in a separate call with just those excerpts and today's date. The query passes the secrets check and gets a ledger row before the call. The findings come back as someone else's words through the chat's read gate. A scan copy uses its invented pages.

Code: `live/web-search.ts`, `ai/call.ts`.
