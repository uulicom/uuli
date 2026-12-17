Decision (2026-12-17, product owner): A chat folder can have subfolders. Each has independent settings. A folder with no overrides follows Uuli's global defaults, regardless of its parent.

Move menus show the full path to each destination. Moving a folder keeps the chats, settings and subfolders together. Selecting a folder selects its direct chats. Deleting a folder leaves surviving child folders at the top level with their contents intact.

See `apps/core/src/lib/server/chat-folders.ts` and `apps/core/src/lib/shell/ChatList.svelte`.
