Decision (2026-12-28, owner): Let parallel workers ask each other about dependencies and share file paths, interfaces and results. Show the choice at launch for both chat plans and saved workflows. The reviewed run keeps the choice. Saving a workflow does not save a permission.

Only workers with the same immediate inputs in one run can correspond. Each worker sees its peers’ assignments, completed summaries and file names, plus its own exchanges. The person running the team can read the messages in Activity. A queued worker can read earlier messages when it starts. To prevent loops, each step can send eight distinct messages of up to 700 characters and reads the latest 16. No background turn starts to deliver a message.

This lets workers agree on contracts without writing into each other’s worktrees. A message gives no authority to run commands, grant access or skip a check. The chat gate screens and fences the content for the receiving profile. Stop, private chats, hidden text and changed folder membership prevent further exchanges. Checks that need multiple worktrees belong in the integration step. Failed checks still block.

Code in `apps/core/src/lib/server/workflows/teammates.ts` and `apps/core/src/lib/server/live/server.ts`.
