Decision (2026-12-16, owner): Keep one conversation when the user changes AI. Label each earlier answer with the AI recorded in its progress. When that information is missing, attribute the answer to Uuli without guessing. The current AI can revise earlier work and describe what each AI reported.

Access can change between turns. A missing connection today says nothing about whether an earlier action succeeded. On a chat request with history enabled, include only the counts of confirmed and unconfirmed connector writes for each earlier request with receipts. Keep receipt IDs, fingerprints, account details and tool payloads out of that summary. A confirmation records what the service reported then. It cannot establish the exact contents or current state. A recap never authorizes a retry.

See `apps/core/src/lib/server/chat/history.ts` and `apps/core/test/chat-context.test.ts`.
