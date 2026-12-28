# Paired phones

- `service.ts` starts and stops device connections. The signed-in desktop window controls pairing.
- `storage.ts` keeps the device identity, credentials, trusted keys and direct certificate in Keychain. Tests use the platform's memory store.
- `reviews.ts` shows the fields and choices of a pending desktop card. Rebuild those choices from the current request before applying an answer. Keep the desktop code on the computer.
- `bridge.ts` accepts the shared client's verified requests. Chat, attachment and permission handling stay in the usual desktop paths.
- Chat lists include folder nesting. Link a handoff to its parent only when both are visible in the same folder and fit in the response.
- Accepting and finishing a phone turn wake the desktop over its local event stream. The phone gets a stop handle, distinct user-facing updates, approval cards when needed and a completion signal. It reads the saved reply when finished.
- Chat deletion reviews the full visible family, defaults each worktree to Keep and rechecks the desktop snapshot before cleanup. Use only the live paired connection. Do not send checkout paths or cleanup tokens.
- `companion.ts` resolves folders, named agents and chat model choices against desktop data. Custom portraits are requested by agent and current icon. Check both before sending a thumbnail. The same module serves Your Day, tasks and notes.
- `workspace.ts` binds a mode review to the current provider, project and session. It lists registered projects by ID and name, preflights creation and sends links through the normal desktop checks. Keep these requests live-only.
- `media.ts` serves bounded chunks from visible chat attachments and generated files on request. Recheck the file and chat on each read.
- `calendar.ts` shows pending calendar reviews on visible chat lines. Only a complete add-event card supports a mobile decision. The desktop rechecks access and the pending plan before accepting a decision.
- Command-Shift-L on Mac or Ctrl-Shift-L on Windows and Linux opens pairing. Phone access starts off. Direct connections bind only to the verified Tailscale IPv4 address. Daily Dev uses port 4615 and its own credential service. Installed Uuli uses 4614. Installed Uuli can opt into the production relay. Mac, Windows and Linux daily Dev offer staging. Keep pairing, credentials and revocation separate for each profile. Private Mode turns off both direct and relay access.
- `network.ts` provides the desktop transports. `ledger.ts` records the destination, purpose and size before sending.
- `relay-tail.ts` sends fixed event labels, sizes and durations to the local Terminal only while the staging relay tail is open.
- `uploads.ts` keeps encrypted parts by paired device in memory. A fresh connection can resume with a fresh grant. Receipt offsets count contiguous bytes. JPEGs are decoded into bounded PNGs before desktop attachment checks.

- `workbench-repo.ts` and `workbench-repo-preview.ts` provide paged repository reviews, files and raster comparisons. Check the current chat and live connection before every action. Bind reviews to one visible checkout, peer and session.
- `terminal-start.ts` handles phone-signed challenges, permission and one-use desktop starts.
- `workbench-terminal.ts` connects a shared or dedicated terminal tab to one live phone. See the [project terminal decision](../../../../../../docs/decisions/2026-12-27_project-terminals.md).

- `inbox.ts` reads the unread flags on saved answers and the current live decisions. `alerts.ts` persists only notification references. A pending decision wake expires after five minutes, a reply after fifteen. A delivered opaque route can resolve only for its original pairing and visible item for up to a day. Mutes and desktop-local quiet hours change interruptions only. Direct supports Inbox without a push registration.
