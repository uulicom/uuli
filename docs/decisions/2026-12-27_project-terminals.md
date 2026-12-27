Decision (27 Dec 2026, @joshxpierce): Give desktop project chats a local interactive terminal. A click or the terminal shortcut opens a login shell in the chat's current checkout. A session in a linked worktree stays there. Keep external tools available in the dropdown.

A person controls this terminal with their own account permissions. No provider, handoff, repo configuration or background automation can type into it. The normal review cards still govern agent commands. Selected output enters the composer as labelled, fenced data only on request. The user can edit or discard it before sending through the usual chat gate.

A person can share one existing repository tab at a time from the desktop drawer with a connected paired phone. Each share belongs to that tab, device identity, transport, chat and checkout. Allow up to three simultaneous shares. Viewing includes scrollback and new output. Stop sharing when the drawer closes or after 30 minutes. Opening the phone view never creates a shell.

To start a new, dedicated terminal away from the computer, the person opts in once per paired phone and connection. Their first authenticated start prompts a review on the desktop. Each start and return to typing signs a fresh challenge with a device key protected by biometrics or passcode. Bind the approval to that key and pairing. Reject changed keys. Revocation in the pairing window stops these sessions. Unpairing clears approval.

Only the main desktop dashboard can claim an approved start and launch the default shell. It may remain in the background. Resolve the current repository on the desktop. A unique signed scope separates each phone terminal from existing tabs. Stop a dedicated terminal on revocation, Stop, share expiry or loss of its desktop runner. It runs as the signed-in desktop user and is not confined to the project folder.

A dedicated phone terminal follows the phone pane's measured grid on live reads. Release leaves the shell running. End requires confirmation and a current one-use control sequence on that dedicated tab. Acknowledge it after native close. A phone may neither resize nor end a manually shared desktop tab.

Typing in an existing manually shared terminal still needs local authentication on the phone and a separate approval in the signed-in desktop window. The person should know these commands run with their desktop account's full permissions. Allow typing for up to five minutes while the phone follows this tab. Returning to view only, switching tabs on the phone, losing the connection or leaving the session releases control. Reject stale or repeated input. Only the local main window can call the native terminal commands.

Keep each terminal and its latest 2 MiB of output in memory through drawer, chat and WebView changes. End its processes on tab close or app exit. Bind every desktop call to this launch, main window, chat, work session and checkout. Renew access only while file access and project identity still check out. Never log shell input or output.

See `apps/desktop/src-tauri/src/pty.rs`, `apps/core/src/lib/server/live/terminal.ts` and `apps/core/src/lib/server/remote/workbench-terminal.ts`.
