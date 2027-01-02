# Export with a password

Decision (2026-12-01, @joshxpierce): the user can save everything they made and chose in Uuli to one file on their Mac, encrypted with a password, and restore it. The file is unreadable without the password. A paid off-site backup is a separate, later decision: it changes hard rules 1 and 6 and the single-device decision.

- **What it holds.** What the user told Uuli and corrected (beliefs by `you`, corrected beliefs), their list, what matters to them, their answers, the lessons Uuli learned from them, their rules and built-in category switches, and the settings they chose (access, people, voice, writing choice, their AI's recent changes, the plan fees they typed). Not what Uuli gathered: a scan rebuilds that.
- **How it is locked.** A key made from the password with scrypt (N 2^15, r 8, p 1, a random 16-byte salt), then AES-256-GCM with a random 12-byte nonce. The file is a small JSON header and the encrypted body. A wrong password or a changed file fails cleanly. Uuli never keeps the password, so a lost one cannot be recovered; the screen says so. At least 8 characters.
- **Where it goes.** `Uuli-export-<date>.uuli` in a folder the user picks, `~/Documents` by default, written readable by the user only. Nothing leaves the Mac.
- **Restore.** Every row not there already comes back; settings are set; typed plan fees are added beside the ones already there, which win; built-in category switches return as the user left them; restored beliefs and rules are embedded again on the Mac.
- Code: `apps/core/src/lib/server/export.ts`, `/api/export`, `/api/restore`; Settings, "Your data" (`lib/settings/YourData.svelte`), with the Open Brain import beside it. Tests: `apps/core/test/import-export.test.ts`.
