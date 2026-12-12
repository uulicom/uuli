# An item shows the words it rests on

Decision (2026-12-11, @joshxpierce): every item Uuli puts on Your list from a message shows where it came from: the app and the channel, group or person, the words of the message the job rests on, and the conversation around it on a press. The sorter is told the user's names, and reads a chat app's notification as a notification from its own channel or sender.

Why: on 11 Dec 2026 the owner's list held items that were not his and that he could not make sense of. A notification that named a colleague was listed as his problem to fix. One item was titled for one job while its message was about another, because the lines "before it" came from a whole Slack workspace, not its channel. A promise's card showed the other person's previous line, which was about something else. No card said which channel it came from, and none could show the conversation.

## What the sorter is told

- The user's first names (`ownerNames`), in one line of the prompt through the gate. A job is for whoever the line asks it of: a line that asks the user by name is theirs even when it names others, and a job asked of someone else is not, even when the same line greets the user. Their own name leaves as it does in Get it ready.
- A notification's header is Uuli's own fixed words. Its place (the channel or sender, with its workspace) is the app's text, so it goes under the header fenced, judged and held like anyone else's words. The author's name starts the line.
- A chat app's notification whose title is the workspace is keyed by the channel or sender inside it (`alertMessage` in `packages/funnel/src/messages/read.ts`), so the lines before a line are from the same place.
- A notification a tool sent (a tracker, a build, a feed) that neither names the user nor is assigned to them is not an ask of them.
- Home and family count like work. An ask is an ask and a promise is a promise, whoever it is with.

## The quote

- For a new thing the sorter gives `quote`: the words of the line the job rests on, copied word for word.
- The Mac keeps it only when the line holds those words (`quoteIn` in `watch/sort.ts`: spaces, case and curly quote marks aside). Anything else is the AI's own and is not kept.
- A new thing with no such words is not dropped: it waits apart (`2026-12-11_an-item-uuli-is-not-sure-of-waits-apart.md`).
- What the user typed themselves (the Add box, a chat) needs no quote.

## The card

- "Rests on" shows the quote when it says less than the line already shown.
- "From Slack · #garden (Allotment) · 2 h ago", then Show conversation: every kept message the item rests on, with the lines around its first one and before each later one, from its conversation in its own app, the item's own lines marked. Never a mail's attachment. Read on the Mac for the user's screen; nothing leaves.
- An item keeps its source after the user corrects it: the source is the message it rests on, not who changed it last.
- A promise's card shows the user's own words. The line before it is in Show conversation, never shown as what was asked. The read of what the item is about hears it the same way: the user's line as the promise, the line before as one it may not be about.
- Open in the app: `2026-12-11_an-item-opens-where-it-came-from-on-your-click.md`.

Code: `watch/sort.ts`, `watch/source.ts`, `lib/keepers/Source.svelte`, `/api/keepers/source`, `keepers.quote`.
