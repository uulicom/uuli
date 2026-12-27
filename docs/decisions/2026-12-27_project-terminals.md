Decision (27 Dec 2026, @joshxpierce): Give desktop project chats a local interactive terminal. A click or the terminal shortcut opens a login shell in the chat's current checkout. A session in a linked worktree stays there. Keep external tools available in the dropdown.

A person controls this terminal with their own account permissions. No provider, handoff, repo configuration, remote phone or background automation can type into it. The normal review cards still govern agent commands. Selected output enters the composer as labelled, fenced data only on request. The user can edit or discard it before sending through the usual chat gate.

Keep each terminal and its latest 2 MiB of output in memory through drawer, chat and WebView changes. End its processes on tab close or app exit. Bind every desktop call to this launch, main window, chat, work session and checkout. Renew access only while file access and project identity still check out. Never log shell input or output.

See `apps/desktop/src-tauri/src/pty.rs` and `apps/core/src/lib/server/live/terminal.ts`.
