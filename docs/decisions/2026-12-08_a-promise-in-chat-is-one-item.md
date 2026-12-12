# A promise in chat is one item, in a few words

Decision (2026-12-08, eval 13 gaps 3.2 and 3.14): what the user tells a chat lands on Your list once, titled as the job, in the state they said.

Why: Theo's landlord call and Ollie's shift each showed twice from one message, and Marcus's cones too. A list tool made one item and the "I'll…" Noted line made a second, titled with the whole sentence. "At the top" stayed in a title with no date. A reply to Sian was titled "Reply to Rosie". Fatou's "a second protocol in January" was due 1 January. Arjun's "Kavya will do it herself" closed the item as done. Callum's "No action needed" took away an ask he still had to answer.

## One item

- A promise told in chat reaches the list only by a list tool's call or a `Listed:` line, titled as its job ("Call the landlord about the boiler at lunch"). A `Noted:` line never changes the list (`2026-12-09_your-list-item-has-one-state.md`). The frame ("I'll", "I told Kim I'd") and the due's date come out of a job's title (`promiseJob`). Someone told keeps their name after the job: "Bring the cones (told Kim)".
- An add near an open item with the same person and job is offered as the same thing, never joined on its own (`2026-12-09_your-list-item-has-one-state.md`).

## Where it goes and when

- "At the top", "top of my list", "top priority" or "first" ending the title place an item and never name it. Uuli has no order of its own to set, so such an item with no day is due today, which puts it in Now. Read in a chat's add tool and a Listed add.
- A month or a year with no day ("in January", "next month", "the new year") is no due for an ask or a promise, from the AI or the rules. A plan keeps it.
- A thing named instead of a date keeps its time: "by the demo" is due when the demo starts; "before the demo" is still the day before.
- A reply's title names who sent the line: "Reply to Rosie about the sleepover" for Sian's line is "Reply to Sian about the sleepover". "Text" or "call" with no "back" is a job of its own and stays.

## Its state

- A chat's close "someone else did it" is a hand-off: the item waits on them (who the chat names, else who it is with) under Waiting on them, never done.
- A chat taking an item on, or setting who agreed, opens an item done or taken off in the last 14 days again, as the user's word, with the card's Undo. An older one is added again.
- The ask card's "Not for me" has "Say no" beside "No action needed". The ask stays, not taken on, with "You said no, and still owe them an answer" and a note that the answer is no, which Get it ready reads. The card says who still needs an answer. Undo puts it back.
- The user's own message is read point by point: "5) Add: pack the drops" asks to add, as "Add: pack the drops" does.
- "The field trip one is mine" is a yes, as "that one's mine" was.

Code: `promiseJob` and `replyToSender` in `apps/core/src/lib/server/watch/job-title.ts`; `nearItem` in `watch/keepers.ts`; `closeItem` and `reopened` in `live/list.ts`; `saidNo` in `lib/keepers/types.ts`.
