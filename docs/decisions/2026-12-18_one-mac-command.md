Decision (18 Dec 2026, @joshxpierce): A Claude or Codex work session in daily Mac Dev may ask to run one exact Bash command as the user outside the sandbox. The card shows the command, folder and reason. Every run needs a fresh click.

A build or verification step may need signed-in tools, network access or Mac services. The session grant alone does not cover them. The command can change the Mac or spend tokens. macOS controls any administrator prompt. Undo covers only changes kept in the project snapshot.

See `apps/core/src/lib/server/live/mac-command.ts`.
