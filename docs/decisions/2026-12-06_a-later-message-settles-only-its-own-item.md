# A later message settles only its own item

Decision (2026-12-06, @joshxpierce, from the third blind run): a later message changes a list item or an agreed plan only when all three hold. Otherwise Uuli asks; it never picks silently.

1. **It is about the same item.** Same thread and person, and it refers to the item. A line in another thread counts only when it clearly names the item: two of the item's words, and more than any other open item has.
2. **It comes from the person entitled to decide.** The user decides their own promises ("I'll do it", "done", "booked"). The asker decides their own ask ("never mind", "make it 3 instead"). For something agreed between two people, the latest word stands unless the other disputes it.
3. **It settles something.** It accepts, declines, finishes, moves or cancels. "I'll try", "maybe" and chit-chat change nothing.

What this means on the list:

- "Booked", "Paid it", "All sorted", or a yes to "Did you ring them?", closes the ask it answers. When the line clearly names an open item from another thread, that item closes too, with a history line saying who the user told. Two items named as well are each asked about, never closed.
- A yes to a plan is its answer: the reply is kept and the plan is confirmed. The user naming a time for the plan the line before made ("Sunday at 5 suits me" after "Video call Sunday?") is that plan agreed, not a second one.
- A counter-offer ("I can do 9 till 12") is kept as the user's answer, and a chat reads it beside the ask, so the latest word between them is what Uuli says.
- In a chat, "I'll do it" on an item that waits on the user is "Listed: take [n]": the item is the user's now, with Undo.
- A date read two ways is kept and asked about: a weekday said with a date that falls on another day ("Saturday the 21st" when the 21st is a Monday), and "next Friday" when the nearest Friday is in the week ahead. Chats are told the day is unclear and ask.
- A reminder is due ahead or has no date. The Add box reads the date typed.
- A notice that something is ready to collect is an item waiting on the user.

Why: testers saw tasks they had already handled stay under "need you now", an agreed plan shown as unanswered, one call listed twice, and dates guessed silently. Code: `watch/keepers.ts` (`settleElsewhere`, `agreePlan`), `watch/extract.ts` (`SETTLED`, `READY`), `watch/dates.ts`, `watch/context.ts`, `noted.ts`.
