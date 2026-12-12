# A scratch copy offers none of the login, and tells the AI its person's name

Decision (2026-12-08, eval 12: Uuli congratulated an invented Arjun by the developer's first name): a scratch copy outside a sandbox (`isLiveScratchCopy`) never offers the developer's login's own tools, and every call tells the AI the user's own first name.

- Every call from a scratch copy leaves out the login's MCP servers and its claude.ai connectors (`ENABLE_CLAUDEAI_MCP_SERVERS=false`), whatever the tools switch says. Before, a chat or Make with tools on fetched the login's claude.ai connectors. Uuli's own read tools for a chat still go.
- The not-their-login rule now names the user ("The user's name is Arjun.", first name from the reveal, never the Mac account's in a copy), or says Uuli has not given it. Before, the AI had no name of the user's own, and in a long chat it reached for the one in the login's email.
- No settings, CLAUDE.md, auto memory or hooks of the login reach a copy's call: checked on Claude Code 2.1.339 by asking an invented prompt who the user is with the copy's flags. The only thing left is the login's email, which Claude Code attaches to every call. No switch leaves it out: not `--setting-sources`, `--safe-mode`, `CLAUDE_CODE_USER_EMAIL` or turning its built-in plugins off. `--bare` would, but it signs out a subscription login.

Why: the eval must test Uuli on the invented person, never on the developer. With the name given, the same chat on a copy of Arjun's data answered "Congratulations, Arjun".

A real user's own calls are unchanged. Their login is their own, so its email, tools and connectors are theirs, and their own hooks and plugins stay on unless they turn "the AI app's own setup" off (`agentOwnSetup`, absent means on). Their instructions and memory never load either way.

Code: `apps/core/src/lib/server/agent-env.ts` (`notTheirLoginRule`, `CLAUDEAI_CONNECTORS_OFF`), `ai/call.ts`. Test: `apps/core/test/ai-call.test.ts`, "a scratch copy's every call carries none of the login's own setup".
