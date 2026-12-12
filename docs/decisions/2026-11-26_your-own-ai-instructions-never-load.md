# Your own AI instructions never load into Uuli's calls

Decision (2026-11-26, @joshxpierce): Uuli's calls to the user's AI app never load the instructions and memory the user keeps for their own work in that app, with tools on or off and whatever the own-setup option in `2026-11-20_your-ais-tools-only-when-you-ask.md` says. That option covers only hooks and plugins (and with Claude's `--safe-mode`, skills and the rest of Claude's setup).

- Claude: every call sets `CLAUDE_CODE_DISABLE_CLAUDE_MDS` and `CLAUDE_CODE_DISABLE_AUTO_MEMORY`. These leave MCP servers alone, so tools still work.
- Codex: every call adds `--disable memories`. Codex's instructions file still loads, as no Codex switch names it.

Why: with them loaded, Uuli's calls carried what the user wrote for their own work. Their style rules shaped Uuli's replies, and a test on an invented persona called her by the owner's name. How the user wants Uuli to talk is theirs to tell Uuli, not something it borrows from another app. Reading those files as data about the user, under "Learn from my AI sessions", is a separate ruling (`2026-11-27_uuli-learns-how-you-work-from-your-ai-sessions.md`).

Code: `callEnv` in `apps/core/src/lib/server/agent-env.ts`, `CODEX_MEMORY_OFF`. Tests: `apps/core/test/agent-env.test.ts`.
