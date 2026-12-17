Decision (2026-12-16, @joshxpierce): The daily Mac Dev launcher can test interactive chats on the selected profile with Codex App Server or the Claude Agent SDK. The preview and connected tools each start off. Existing release, background, scratch and Fresh Start behavior stays in place.

The running provider can pause for approval and receive the answer for that exact request. A separate model turn could change the arguments or repeat a write. By default, each external call waits for its own card. A stopped turn loses pending approvals. Use the existing request gate, ledger, sandbox and private mode. Do not retry a failed action through another driver.

A user can also confirm all tools for one connection, including writes and deletions. This covers matching requests waiting on that turn and future calls in Dev chats. Match the provider, selected profile, configured server and exact address, or a specific Codex app ID. Include the connected account when supplied. Without account information the choice follows that connection across sign-ins. A name alone never suffices. Keep checks for private mode, text access, work sessions, secrets and oversized inputs on every call. Provider sign-in and approval rules do not grant Uuli permission. Settings → Clients can revoke a service. Switching off connected tools or changing profiles clears these permissions.

Show each explicit setup and tool decision in the chat while it runs. Keep the lines on the completed answer’s trail, separate from model text, without account details or tool arguments.

When the AI reports a missing connection in a tool-free chat answer, offer the missing settings in chat. Each choice lasts across Dev chats on that profile until switched off or the profile changes. Continue the same request with a fresh gate and ledger row. Do not repeat a turn that tried a tool, and keep action approval separate. Offer Keychain access only after a sign-in failure for a configured service the user named.

For Codex connector chats only, a third switch can let the verified Codex executable read the Mac login Keychain database file. Some saved connector sign-ins need this. The file covers more than one service. Uuli never reads or copies it. Verify the signatures of both Codex and its tool helper, and exclude the helper from this exception. Switching off connected tools clears this permission.

In connected Claude Dev chats, include eligible remote tools from official plugins the user enabled in the selected profile. Read the installed version's static server definitions only. Keep the full plugin server name so Claude can use its saved sign-in. Give direct definitions priority. Keep the same address checks and approvals, without loading plugin code, hooks, local commands or credentials. A missing tool does not start a background setup job.

Claude testing uses the installed Claude Code executable. This local evaluation gives no authorization to offer subscription sign-in in a release. Grok keeps its existing path while per-call approval and tool isolation remain unverified.

See `apps/core/src/lib/server/ai/chat-driver.ts`, `codex-app.ts`, `claude-sdk.ts` and `run.ts`.
