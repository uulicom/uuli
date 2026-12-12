# Uuli acts for you: drafts you can undo, a nudge when a promise slips

Decision (2026-11-23, @nickd-ai): Uuli acts only in ways the user can see and undo, and sends a message only on the user's yes to that one send (`2026-11-25_ready-to-send.md`).

- **One record of what Uuli changes.** Moves, moves to the Trash and drafts are steps in one journal on the Mac. Each move's intent is written before it runs, an Undo's included. A draft's path and hash are written first, then the draft as a new file (never over one), then the record that it is there; after a crash a draft is listed only while its file is still the one Uuli wrote. Settings, "What Uuli changed", lists them with Undo; Organize's History shows its own. A draft's Undo moves it to the Trash through Finder, only if unchanged. The journal holds paths, sizes and a hash, never a draft's words.
- **Drafts stay on this Mac.** When Documents syncs to iCloud, drafts go to Uuli's own folder instead, and the draft says so.
- **The slipping nudge.** With no AI, each time Home or the menu bar reads the list, a promise or a taken-on ask that names a person and is overdue by up to 14 days is marked Slipping. One due within a day is not marked but already gets New date and Ask me tomorrow. Never one from before Uuli started, never a promise in someone else's words. No separate card: the row carries the mark. Ask me tomorrow lasts a day and puts the item under Can wait until 9 AM on the user's next morning. Settings, "Mark promises that are slipping", is on by default; off, no row is marked or offered those buttons, and the menu bar has no slipping line. Code: `isSlipping` in `apps/core/src/lib/server/order/rank.ts`.
- **A reply.** Get it ready writes it; for an overdue promise in the user's words its request adds one line asking to follow up.
- **The menu bar.** Up to three lines (what is slipping, the next meeting, Home's Now line), from the same order, refreshed every minute; and "Open Uuli when I log in", off by default.
- **Tools on Codex.** On Codex every call with tools off still keeps one built-in tool, `unified_exec`, which no flag turns off at codex-cli 0.167.0 (NEW-1991). The ledger counts a command it called.

Why: acting for the user is only trusted when each act is visible, undoable and started by them. Not this round: Reminders, Calendar, notifications, a chat that proposes moves.
