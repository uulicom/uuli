Decision (2026-12-22, owner request): Connect named MCP accounts once in Agents. The primary AI may research the user's setup request through the web search gate and propose a draft through the chat gate. Only a reviewed Connect or reconnect can initiate authorization or install and run a local command. That command runs with the Mac user's privileges. Its private home separates accounts but does not sandbox the program.

Folders enable specific accounts. Child folders inherit each grant until overridden. Agents can restrict access by service. Plan caps access at reads. Writes require approval for one call, the session or that folder and tool, except in authorized Developer Mode Auto. Treat missing annotations as writes. A user override changes the classification for that account. This keeps one agent usable across projects.

A connected write tool can send a message through Gmail or Slack without the delay or Undo offered by Uuli’s own sender. A session or folder grant for that account and tool continues to apply after someone else’s words enter the chat. Choose Allow once to review each send.

Store credentials per UUID in Keychain under `ai.uuli.connection`. Keep provider configurations untouched. Record service requests before dispatch and fence results for the selected AI. Keep diagnostics to operation, outcome and duration.

Code in `apps/core/src/lib/server/connections/`.
