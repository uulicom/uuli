# An item Uuli is not sure of waits apart

Decision (2026-12-11, @joshxpierce): when the user's AI reads a line as a job but is not sure it is a job, or that it is the user's to do, the item waits on Your list under "Not sure these are yours" until the user says. It is never dropped and never placed among what needs them.

Why: Your list is a safety net, so a real ask must not be lost because the AI was unsure. But an item that is not the user's, placed among the ones that are, makes the whole list less trusted. A separate place keeps both.

- The sorter gives `sure`. Only an explicit true counts: false, or no answer, means it could not tell the line is a job or that it is the user's.
- A new thing whose quote the Mac could not find in its line is unsure too (`2026-12-11_an-item-shows-the-words-it-rests-on.md`).
- The row keeps `unsure`. The order sets it apart (`unsure` section in `order/rank.ts`), so it is not on Home, not in the sidebar's count and never slipping. No reader that speaks for the user's list gets it (`listRows` leaves it out unless asked): not a connected AI, a chat, recall, a draft or a plan. Your list's header counts it apart, as "to check".
- The card has two answers. "Yes, it's mine" puts it where its state says it belongs. "Not for me" takes it off, with the reason kept. Both have Undo. Any other change the user makes to the item, a press, a typed change or their own later message about it, also answers it as theirs, through the one writer. Another person's line never does. Clear these never takes one.
- A scam warning is never unsure: the link check's word stands.

Code: `watch/sort.ts`, `watch/keepers.ts` (`answer`, action `yours`), `lib/keepers/UnsureCard.svelte`.
