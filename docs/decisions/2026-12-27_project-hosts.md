Decision (27 Dec 2026, @joshxpierce): A person can explicitly select a verified SSH project host for one desktop chat. SSH config aliases and Tailscale discovery are independent opt-ins. Read only literal endpoint fields. Ignore executable directives and forwarded connections.

Show the destination, folder and ED25519 fingerprint for independent verification before connecting. Use the system OpenSSH client, a pinned known-hosts entry and the user's SSH agent or available keys. Never store passwords or automatically accept a changed key. Start a local sharing ledger entry for the alias before each connection, without command contents. Remote commands and terminal input run with that remote account's permissions. Block host changes during active work. Never silently fall back to a local project.

See `apps/core/src/lib/server/hosts/` and `apps/desktop/src-tauri/src/pty.rs`.
