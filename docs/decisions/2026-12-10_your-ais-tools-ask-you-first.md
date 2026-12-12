# Your AI's tools ask you first

Decision (2026-12-10, @joshxpierce; replaces the part of `2026-11-20_your-ais-tools-only-when-you-ask.md` that let every tool of the user's own MCP servers run without asking): with "Let Uuli use this AI's tools" on, a tool from the user's own servers runs only after the user allows it. A yes holds for that tool in that chat until someone else's words enter the chat after it, or a call names a target its card did not show. Codex gets no tools, because it cannot stop to ask.

Why: a security review found that with the switch on, Claude got `--allowedTools mcp__<server>` for every server, and Codex an approve-all override, so every tool ran with no one checking. Other people's words (messages, invites, page titles) reach a chat fenced, but only the prompt stood between a line written to steer the AI and, say, a mail sent. Codex's rules go on stdin with the prompt, and it cannot pause to ask.

## How it asks

- The first call to a tool in a chat shows a card in that chat: the service, the tool, and exactly what it would send, field by field, as plain text. A value over 400 characters shows cut, with "Show all". A card carries at most 100,000 characters of input and says when the rest is not shown.
- "Allow in this chat" lets that tool run, and later calls to it in the same chat run without asking while the yes holds. "Not now" refuses that one call and remembers nothing. A new chat asks again.
- The yes lapses, and the next call asks again, when someone else's words enter the chat after it (amended 2026-12-10, `2026-12-10_after-someone-elses-words-every-change-waits.md`): a line Uuli's own tools read with someone else's words, fresh lines of others' words in a turn's prompt, or another of the user's tools running, since Uuli cannot see what it gave back. The tool's own run keeps its yes.
- The yes covers only the targets its card showed: the value of each field whose name says who or where (to, cc, recipient, channel, url, path and the like) and every email address and web host in the input (`targetsOf`). A call with a new one asks again. Other cards waiting for the same tool run on the yes only when they name no new target.
- No answer in 5 minutes (`PERMIT_WAIT_MS`), or the call ending first, counts as no. What a chat allowed is kept while Uuli runs, for the last 500 chats, and is forgotten on restart.
- Make something and a Change ask the same way. Each request is its own scope, so a yes covers that one request ("Allow for this request"). Their card shows over whatever screen is open. So does a chat's card when that chat is not on screen.
- A call with nowhere to show a card gets no tools: today that is a question asked through `/api/ask` with no chat. Calls Uuli makes by itself still never get tools.
- The AI is told, in `TOOLS_RULE`, that a tool may come back not allowed, and then not to try again in that answer but to say what it would have done.

## The mechanism (Claude)

- The login's servers less Uuli's own go in the call's 0600 file as before, with none of them in `--allowedTools`. Only `uuli-local`, Uuli's own read tools with their own gates, stays allowed ahead.
- The same file names Uuli's asking server, `uuli-ask` (`/mcp/ask` on the app's port, a bearer token made for that one call, never in argv), and Claude gets `--permission-prompt-tool mcp__uuli-ask__permit`. The server answers only while that call runs; the token ends with it, and any card still showing counts as no. It is under `/mcp/`, so the dashboard's cookie lock does not catch it.
- The contract, checked on Claude Code 2.1.341 against a stub server and against the docs (https://code.claude.com/docs/en/cli-reference, https://code.claude.com/docs/en/errors, section "Permission prompt tool returned an invalid result"): the tool is called with `{ tool_name, input, tool_use_id }` and answers with one text block holding `{"behavior":"allow","updatedInput":<input>}` or `{"behavior":"deny","message":"..."}`. Uuli always sends `updatedInput` as the input the card showed, since versions 2.1.86 to 2.1.206 need it.
- The wait streams as server-sent events, with a ping every 15 s (and a progress notification when Claude sends a progress token). The server's own `timeout` in the file and `CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT` are 6 minutes, so Claude's 60 s request limit and 5 minute idle limit do not cut the wait short.
- Claude checks allow rules, hooks and the permission mode before it asks the tool: an allow rule given with `--settings` ran a tool without asking in a live check. So a call with the login's tools loads none of the user's settings (`--setting-sources project,local`), whatever "own setup" says: no `permissions.allow`, `defaultMode` or hook of theirs can skip the card. The call's folder is new and untrusted, so Claude ignores a project allow rule there (seen in the same check). The cost: hooks, plugins and other user settings do not load on these calls. Their sign-in part comes back with `--settings`, from a 0600 file in the call's folder: `apiKeyHelper`, `awsAuthRefresh`, `awsCredentialExport`, and the `env` values that say where requests go, how they sign in and which model names that service knows (`SIGN_IN_ENV`), nothing else. So a login through a key command or a company gateway still signs in. Checked live on 2.1.341: with it, Claude reached the gateway the settings named with the helper's key and the card still asked; without it, "Not logged in".
- What this does not reach: managed (policy) settings cannot be left out. An administrator's allow rule, permission mode or hook still applies.

## Codex

With Codex as the AI, the switch does nothing (`toolsAllowed`, and `callAi` refuses tools to any app but Claude). Every server its config files list is turned off by name, as with the switch off. Settings shows the switch greyed out and says: "Tools need Claude for now. Codex cannot stop to ask you before a tool runs, so with Codex this switch does nothing."

Unchanged: Uuli's own `uuli` server stays out; background calls never get tools; built-in tools stay off; the server settings stay in a 0600 file in a 0700 per-call folder, never in argv; the ledger row is written before anything leaves.

Code: `apps/core/src/lib/server/ai/permits.ts`, `ai/permit-server.ts`, `agent-tools.ts` (`toolArgs`, `toolsAllowed`), `ai/call.ts`, `routes/mcp/ask`, `routes/api/permits`, `lib/permits/`. Tests: `apps/core/test/permits.test.ts`, `apps/core/test/ai-call.test.ts`.
