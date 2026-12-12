# "Not for me" teaches where to stop listing

Decision (2026-12-11, @joshxpierce): after three items from one channel, group or sender are waved off as "Not for me", Your list offers "Stop listing from <place>?". A yes stops Uuli reading that place for the list. Nothing stops without the tap.

Why: a correction that teaches nothing has to be made again every day. A bot's notifications about other people's work were waved off one by one and kept coming.

- Counted by the app and the conversation's own key in it, and the stored reason (`not-mine`), never by any word of a message. One address in Mail and in Messages is two places.
- Stop listing: new lines from that place are not read for the list and not sent to the sorter. The day, Memory and search still keep them, so this is not a never-store rule. The link check still reads them on the Mac, so a scam there is still warned of.
- Keep listing: the offer for that place is not made again.
- The muted places show at the top of Your list with List again. Stop listing has Undo.
- Items already on the list stay as they are.

Code: `watch/muted.ts`, `/api/keepers/muted`, `lib/keepers/Muted.svelte`, `listedLines` in `processors/commitments.ts`.
