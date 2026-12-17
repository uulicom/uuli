# Chat updates stay with the answer

Decision (2026-12-17, @joshxpierce). Give a finding or milestone its own place in the conversation while Codex keeps working below it. Keep each update where it arrived, including when a follow-up joins a running request. Prompts, updates and replies show the local time to the second. An update has the same copy, note and task actions as a reply. Show recent steps separately with a way to see all activity.

People can miss important news in a long list of steps. Only completed public messages and explicit updates belong in the thread. The sidebar shows which chats need attention, how long work has been running and what finished while the user was away. A pending approval takes priority. A quiet stretch alone cannot tell us whether a task is stuck.

See `apps/core/src/lib/server/chat-progress.ts`, `lib/chats/activity.ts` and `lib/shell/ChatList.svelte`.
