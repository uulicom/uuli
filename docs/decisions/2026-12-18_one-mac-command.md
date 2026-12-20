Decision (18 Dec 2026, @joshxpierce): A Claude or Codex work session in installed Uuli for Mac and daily Dev may ask to run one exact Bash command or one installed executable with literal arguments as the user outside the sandbox. The card shows the command, folder and reason. Each run needs a fresh click unless a direct Auto request matches a specific action saved in Folder settings. See [project credentials](2026-12-18_project-credentials.md).

An installed tool may use its own sign-in with the normal Mac home directory. Keep shell startup files and inherited tokens out of the environment. Show the account risk with the exact invocation, verify the executable again before launch and keep the token flow separate. Never replay a write automatically on an authentication error.

A build or verification step may need signed-in tools, network access or Mac services. The session grant alone does not cover them. The command can change the Mac or spend tokens. macOS controls any administrator prompt. Undo covers only changes kept in the project snapshot.

See `apps/core/src/lib/server/live/mac-command.ts`.
