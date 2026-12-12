# Grok Build can ask Uuli for context

Decision (2026-12-12, @joshxpierce): On Mac a user can connect Grok Build to the same local MCP server as Claude Code and Codex. Grok can request context under the same sharing rules and recording requirements. Only Claude Code and Codex can write the reveal and replies.

Reading a third app's history and starting model turns would each need separate controls. Connecting an MCP client needs neither.

The Connect route registers the bundled `apps/core/mcp-bridge.mjs` for Grok and Codex so a new session can authenticate from Keychain without inheriting a shell secret.
