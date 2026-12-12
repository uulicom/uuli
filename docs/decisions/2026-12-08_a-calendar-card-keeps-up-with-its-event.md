# A calendar card keeps up with its event

Decision (2026-12-08, eval 13 gap 3.8): one waiting card per change to an event; a card goes when the event changes under it; a Yes finds the event where it is now; the Fix card says the calendar's day; the chat's AI hears how each card stands; and a Yes takes the list along.

Why: after a Yes on Bron's move, her rename card said "That event is not on the calendar any more" and stayed. Ray and Fatou kept a Fix card saying "your calendar still says 10 AM" after the move was made. Arjun got two cards for one move, the second saying "still says 3 PM" when the calendar had it on another day. After his Yes, the next answer said the move still needed his Yes. Ray's tea, linked to its event, went to 26 Dec when the event moved to the 19th, the day the item already had.

## One card, kept true

- A change made to an event retires the waiting cards it made stale: a move retires every waiting move and Fix for that occurrence; a removal retires every card for it. A new waiting card replaces an older one of the same kind for the same occurrence. Retired cards leave the user's line and stay in the journal as `retired`, with why.
- A Fix card is never offered beside a card that already waits for the event, or for an event this turn changed. Still once per event per chat.
- A card of another kind stays (a rename beside a move). On Yes, a card whose event is not at its old start is found again by the calendar's own id: one occurrence with that id, and the change goes there. None, or a series with several, and the card is retired with "That event is not on your calendar as it was any more". A move to a time the event already has is retired with "Your calendar already has it at that time".
- The Fix card names the calendar's day when it differs from the day that stands: `"Go/no-go" is Fri 11 Dec, 4 PM; your calendar still says Thu 10 Dec, 3 PM`.

## The AI hears the cards

- The conversation sent to the AI is text only. Each chat turn also gets the chat's calendar cards, newest twelve, each with how it stands now: waiting, done, undone, not now or taken back (`cardStates`), judged by the chat's gate like any line.

## On Yes, the list follows

- A Yes on a move or a removal takes the list along as a change made at once does (`followEvent`): each linked item moves too, with its own card and Undo.
- A linked item takes the event's new time (or its new day, for an item kept as a day), never its own due shifted by how far the event went. An item already there is left alone.

Code: `live/calendar.ts` (`retireStale`, `followTheEvent`, `itemsFollow`, `cardStates`, `offerFixes`), `live/list.ts` `dueAfter`. No new setting or schema column; the journal's `state` gains `retired` and a `why`.
