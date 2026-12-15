# Recover an AI connection

Decision (2026-12-14, Uuli engineering): Pause background sorting for the affected Claude or Codex profile when it rejects a sign-in or reaches a limit. Keep user requests available. Only the user can start a browser sign-in, switch providers or repeat a chat request.

A login check can pass while requests fail. Retrying every incoming batch then repeats the same failure. A request that ran tools may already have changed something, so replaying it automatically is unsafe.

- A rejected sign-in or limit delays the next background attempt by five minutes. Three consecutive other failures start a one-minute delay. Repeated failures double the delay up to an hour. The pause lives in the running core.
- The next eligible sweep retries through the existing queue and privacy checks. Unsent lines keep their attempt count. A successful request clears the pause for its profile.
- The sign-in button starts the selected provider's own login and verifies its status. It does not change sharing, register tools, or send a test prompt. The desktop log records the time, provider and fixed failure or recovery category.

See `apps/core/src/lib/server/ai/health.ts`, `apps/core/src/routes/api/connect/+server.ts` and `apps/core/src/lib/server/processors/commitments.ts`.
