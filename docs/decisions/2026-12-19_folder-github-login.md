# Choose a GitHub CLI account per folder

Decision (2026-12-19, owner). Use the active github.com account by default. A folder can select a signed-in login for its own chats, including their isolated worktrees. A new selection applies to subsequent operations. Keep a running operation on its original account and keep the watcher's account checks before merging.

Use the installed GitHub CLI to list logins on request and verify the selected identity through the GitHub ledger. Keep only the login name in settings. Give each operation a private, temporary CLI configuration with that name, using the CLI's own Keychain access. Never switch the global account or copy a token. Stop if the reported identity differs. A separate explicit CLI token override still controls its own direct command.

See `apps/core/src/lib/server/live/github-profile.ts`.
