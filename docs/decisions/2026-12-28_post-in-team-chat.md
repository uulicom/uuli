Decision (2026-12-28, owner): Send a Team chat post through its parent chat and show the post and the parent’s reply in that team’s conversation.

The person can stay with the team. The parent keeps the conversation in one place and can ask one active teammate to respond when coordination is allowed. Only a real worker update appears under that worker’s name. Questions expire with the attempt and cannot grant access or change an assignment. Retrying a send reuses the same message ID on the client.

Code in `apps/core/src/lib/server/chats.ts` and `apps/core/src/lib/server/workflows/teammates.ts`.
