# The first run reads the Mac with one button

Decision (2026-12-06, @joshxpierce, from the ease-of-use review): the first run opens with Uuli and the AI profiles found on this computer, then the one question about messages and the calendar, one sentence of what Uuli will read with one button, "Read my Mac", then AI permissions when a primary AI was chosen, and the read. "Choose what it reads" beside the button opens the full access screen as it was, starting from the same choice. The defaults are the access screen's: every place, the usual sources, document text, searches, Mail and the first prompt of each AI session on, and the primary AI chosen on the landing. Each Connect adds Uuli to that profile on its own click. Several profiles may connect, and the person chooses one as Uuli’s primary AI or continues without AI. The sentence says what leaves: "Nothing leaves it" only with No AI, else that a short summary goes to that AI.

- The setup walkthrough is no longer part of the first run. Its rows (Full Disk Access, Accessibility, calendar accounts, message previews) are in Settings, "Mac permissions". Full Disk Access is asked with the yes. Uuli never flips a setting itself; each row opens System Settings, and each can be skipped.
- Uuli's own voice is the default, so no voice picker comes before the first play. The picker stays in Settings.
- A returning user opens on Home. `/?reveal` shows what Uuli knows, `/?again` runs again, and `/?landing` keeps the old start screen.
- The reveal's gate offers "Show me the short version", which opens the summary.

Why: the first run asked about 45 decisions and 13 clicks before one useful thing. A new user cannot tell which controls matter; the defaults are what nearly everyone picks.

Code: `apps/core/src/routes/+page.svelte`, `apps/core/src/lib/flow/ReadMyMac.svelte`, `apps/core/src/lib/flow/Setup.svelte`, `apps/core/src/lib/reveal/RevealGate.svelte`.
