# Grok Build can be the primary AI on Mac

Decision (2026-12-12, @joshxpierce): On Mac, Grok Build 1.0.77 or later can write the reveal, answer chats and handle the other requests for the primary AI. It can also ask Uuli for context through the local MCP bridge.

Each request uses the same gate and ledger as Claude Code and Codex. A temporary home isolates the run from other apps’ settings and from the user's own Grok sessions. The strict sandbox and a limited tool list keep direct shell and file tools out. Only Uuli's scoped server is available in a live chat. The isolated search request can use native web search.

A private prompt file keeps long text and pictures off the command line. When a login nears expiry, Grok can renew it before the run. Uuli checks the expiration again because a successful command can leave an expired login.

The existing AI prompts switches control reading Grok’s interactive prompt log. With only first prompts enabled, Uuli keeps at most one prompt per session. It skips shell commands, replies and tool logs.
