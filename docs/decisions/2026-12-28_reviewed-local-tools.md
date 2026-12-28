Decision (2026-12-28, @joshxpierce): Let people review a local MCP program from their Claude profile separately from enabling connected tools. The program can start in ordinary interactive chats with that profile. Turning off connected tools removes these permissions. A change to the definition or resolved executable invalidates its approval.

Claude can run a server that uses the person's own login. An HTTPS address alone cannot represent it. Review covers running the program as the user, including its dependencies, file access and network activity at startup. Keep its configuration out of the provider and diagnostics. Only pass tool listings and individually approved calls through the bridge. Recheck access, record each service request first and apply the chat's write receipts. Never import project commands, run these programs in Plan mode or start them from background jobs.

See `apps/core/src/lib/server/ai/local-programs.ts` and `local-tools.ts`.
