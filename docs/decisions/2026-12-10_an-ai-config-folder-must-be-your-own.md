Decision (2026-12-10, @joshxpierce, the security pass): Uuli starts the user's AI app only from a config folder that is theirs: inside the home Uuli reads, after links are followed, owned by this login and not writable by anyone else. Any other folder is refused before the AI app starts, whether a request named it or it was saved.

Why: the config folder decides which programs the AI app starts, its MCP servers and its hooks. A security review found that `/api/connect?profile=` and a saved pick took any folder, so another account on the Mac could write one in /Users/Shared and have Uuli run its code as this user. A saved pick from Settings was already a detected login; this check covers every other way in (Connect, a run's saved choice, a restore).

Code: `ownProfileDir` and `agentEnv` in `apps/core/src/lib/server/agent-env.ts`; tests `apps/core/test/own-profile.test.ts`.
