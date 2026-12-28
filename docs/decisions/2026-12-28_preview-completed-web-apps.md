Decision (2026-12-28, owner): Start a completed web app locally from the parent chat. Keep individual files behind the app. Only offer a reviewed AI troubleshooting handoff if local startup needs help.

Use the finished, combined working copy so the page loads its styles and scripts. Serve static web assets from the visible result or review the sandboxed server command in the parent chat. Verify readiness and offer Open preview, Restart and Stop. Keep the parent’s workspace and grants unchanged. A summary or agent-supplied URL cannot start a server.

Code in `apps/core/src/lib/server/live/result-preview.ts` and `apps/core/src/lib/chats/WorkResults.svelte`.
