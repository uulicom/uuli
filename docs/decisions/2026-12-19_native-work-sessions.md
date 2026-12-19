# Native tools in trusted Auto work sessions

Decision (2026-12-19, Josh and Codex): In daily Mac Dev, offer a separate, explicit trust decision in an eligible Auto work session. Ordinary development in the reviewed checkout then runs through Codex or Claude Code. Uuli keeps context, worktrees, connected tools, parallel chats and managed previews. A refusal keeps the existing controls. Session, checkout identity, provider profile, edits, commands and connected tools bound the grant.

The previous command proxy lost the checkout, authentication and useful output. Ordinary commands use the selected provider’s own rules. Codex sees the profile’s rules directory and personal instructions. Claude loads the user settings source. Uuli keeps connector configuration separate, excludes project settings that could grant access from a PR, and limits hooks. Codex starts with workspace writes, restricted networking and automatic review. Claude Code uses its Auto policy with Mac user access. Native actions can reach signed-in services and local files. Provider tool results can go straight to that provider outside Uuli's filtering, per-action journal and Undo. Uuli records its own decisions and review results reported to it. It never automatically replays a native turn.

Uuli has no separate catalog of commands for the provider shell. A reviewed CLI override can receive its own Keychain variables and internet access for any arguments during the session. Uuli checks the binding at use, runs the executable with a temporary home and read-only checkout, and filters returned text. This does not constrain remote changes. A new override needs a dedicated choice to save and use it now.

See `apps/core/src/lib/server/ai/native-work.ts`, the two chat drivers and `live/cli-setup.ts`.
