Decision (2026-12-16, owner): In interactive connector chats, keep a local receipt before releasing an approved write. A timeout, restart or repeated prompt must not silently repeat a write. Remembered permissions still go through this check.

Keep the receipt with the user message so it survives Try again and disappears with the chat. Compare fingerprints of the connection, action, prompt, destination and input. Keep the time and confirmation, plus a Linear identifier when available. Never copy the tool arguments or response into the receipt. A failed receipt write stops dispatch.

For a matching unconfirmed Linear issue creation or comment, Codex can check the destination through the same connection and its read permissions. Show the matching identifier when there is one clear result. If the check fails or is ambiguous, leave the outcome uncertain and stop. Other connections stop at an uncertain result. The guard is scoped to a chat and connection. It cannot prevent a service from internally retrying a request.

See `apps/core/src/lib/server/ai/connector-writes.ts` and `apps/core/test/connector-writes.test.ts`.
