# Managed server logs and recovery

Decision (2026-12-22, @joshxpierce): Show each managed service’s output in a chat tab. On failure, let the user expand the last 25 lines directly in the header. Keep the current launch in view on restart.

A port can change when a service restarts. The tab follows the service in its chat and work session. Actions still require the current launch token. Restart uses normal launch review for the configuration. Opening a link requires a verified local listener and a safe path.

Keep up to 2,000 lines in memory within a size limit. Mask injected credential values before display. Keep the smaller passage limit for tool results. Diagnostics can record a failure category or recovery outcome without output, command text or paths.

For crash recovery, write a private receipt per managed process group. A reused process ID cannot establish ownership. Verify the orphaned leader, account, launch marker, worktree and command before sending a signal. Leave unverifiable processes alone.

See `apps/core/src/lib/server/live/preview-process.ts`, `preview-log.ts` and `apps/core/src/lib/chats/ServerLogSession.svelte`.
