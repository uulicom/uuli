# What each thing is about

Decision (2026-11-25, @joshxpierce): Uuli reads what each open item on the user's list is about.

- Every open item gets Uuli's read (`keepers.about`, with `about_key` so a changed item is read again): the job, what done looks like, what it needs (a file Uuli found by name, or what is missing), how firm the deadline is and why, the stakes, about how long, the cares it touches, and Uuli's confidence.
- The rules read every item each sweep: the job is the title; files by the item's subject words (the scan's files and files changed in the last two days, names only); firm when they said "by" or "before" or an event sits within two hours of the due time; the cares it touches. What the rules cannot tell is left blank, never guessed.
- With "Let my AI sort what Uuli flags" on and an AI picked, the user's AI also reads up to eight items, at most every ten minutes (purpose `read`, no tools, on the model the user picked: `2026-12-11_every-call-runs-on-the-model-you-picked.md`): their words fenced in a tag new every call, a message aimed at an AI not sent, people as roles, every item through the read's gate. Its file picks must point at a file Uuli found.
- Your list shows the read in one line that opens on click. With "Let my AI see my list" on, `my_list` carries it too (a found file by name, never its path).

Code: `apps/core/src/lib/server/reads/`.
