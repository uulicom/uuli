Decision (2026-12-16, owner): A chat permission has one button to enable it and one to decline. Keep the scope visible, ask separately for each prerequisite and show the choice in the conversation once confirmed.

Offer “Learn from my chats” in the conversation when someone asks Uuli to remember something with automatic notes off. The user can enable Automatic for future messages or leave their current mode alone. Remember This still saves one selected message. Enabling learning never replays a request or changes permissions for external AI writes.

A disappearing control can leave the person wondering what they allowed. Keep a short entry with the message, separate from words sent to the AI. A lasting result card or a checked action can show its own outcome. Viewing and copying need no history entry.

Code: `apps/core/src/lib/chats/PermissionCard.svelte`, `apps/core/src/lib/server/chat-actions.ts`, `apps/core/src/routes/api/settings/permissions/+server.ts`.
