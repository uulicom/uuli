Decision (27 Dec 2026, @joshxpierce): A person can launch a project action in a new desktop terminal tab after reviewing and applying its repository settings. Show the command, working directory, shortcut, confirmation and launch behavior. A changed configuration needs another review.

Accept only an action ID and reviewed revision from the desktop. Recheck the saved approval, source configuration, current checkout configuration and directory boundaries at launch. Each launch uses a signed terminal ticket. It can run with the user's account access just like typing a command in the terminal. Existing checks need a separate confirmation. No automatic runs, shared terminal input, agent access or phone control.

See `apps/core/src/lib/server/live/terminal.ts` and `apps/desktop/src-tauri/src/pty.rs`.
