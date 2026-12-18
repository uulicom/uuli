Decision (18 Dec 2026, @joshxpierce): Keep a local database record of permission decisions across chats and the HUD. Record the time, chat, provider, profile identifier, action category, scope and outcome. Keep command text, arguments, URLs and approval codes out of the record.

The history lets us count repeated requests before deciding which actions deserve a longer grant. Removing a chat removes its records. A personal reset clears the table.

See `apps/core/src/lib/server/approval-history.ts`.
