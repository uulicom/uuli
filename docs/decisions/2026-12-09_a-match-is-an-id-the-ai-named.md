# A match is an id the AI named

Decision (2026-12-09, @joshxpierce, the round 2 durable fixes, wave 2): two things are the same thing only when an id says so: one the user's AI named in a tool call, one the user tapped, or one Uuli stored when it made the link. No meaning score decides a match alone, and no code reads the user's words to decide what they are about. A meaning score may still build a shortlist the AI or the user picks from.

What holds:

1. **What a telling bears on is found by id** (`bearingOf` in `apps/core/src/lib/server/live/bearing.ts`): the people it names, the lines it fixes, and the messages those lines were formed from (an open item made from one of them, by `keepers.evidence`). Then every claim with the same text, exactly. The telling's words are not read and nothing is ranked by meaning.
2. **In a chat, the AI settles; on a card, Uuli asks.** The note tool gives the chat's AI every line a telling bears on, numbered, and the AI settles each with its own tool; what it leaves is logged as left. A line the user's rules keep from their AI was never given to it, so it is asked "Still right?" on the user's own screen: the rule still holds, and only the user can settle it. On a card ("Not right?"), where no AI was given the lines, every told line, belief and open item left open is asked "Still right?". Under a chat line the chips show three at most, then "and N more", which shows the rest on a tap (@joshxpierce, 2026-12-09, decision 9).
3. **"Did you mean" offers only the refs the AI named** (`Note.ask`). Nothing is offered or bound by meaning to the note, and the user's own earlier line is never dropped for reading like the note.
4. **A message moves an event only through a linked item.** The list item whose evidence holds the message and whose `event_ref` names the event is the link; its due is the new time (`truth/moved.ts`). No title is matched by meaning and no date is read from the words. With no link, nothing is written.
5. **An item and an event pair by the same title**, exactly, on the item's day, a timed item within an hour (`eventsFor` in `truth/linked-event.ts`).
6. **A finding continues the one its writer's AI named** (`Finding.continues`), else one sharing half its about ids; a line about no id continues only a finding with the same text. A bucket and kinds of evidence are no id.
7. **A thought the user's AI saves is saved beside an older one**; only `update_thought`, naming the id, replaces it.
8. **Two notes are one only in the same words** (`oneNotePerText`).
9. **A reveal question's No is the No button** (`answerLine` takes `{ button }`). Typed words are kept as the answer, never read for a no.

Gone with their tables: `STILL_RIGHT_FLOOR`, `PICK_FLOOR`, `SAID_AGAIN`, `MOVED_FLOOR`, `PAIR_FLOOR`, `SAME_THOUGHT`, `SAME_NOTE` (own words), `SAME_FINDING_MEANING`, `TITLE_WORD_LEAN`, `correctionsIn`, `NAMES_TIME`, `FIGURES`, `BARE_ANSWER`. `CANDIDATE_FLOOR` stays: it only builds a shortlist.

Why: each floor that decided alone was set on one tester's case and was wrong on its own table (`2026-12-09_every-threshold-has-its-table.md`): a move bound to the wrong class, a list item paired with another person's call, a new finding kept under an old handle (eval 12). The AI in the turn reads the words; code keeps the ids.

Code: `live/bearing.ts`, `truth/bind.ts`, `truth/candidates.ts`, `truth/moved.ts`, `truth/linked-event.ts`, `truth/findings.ts`, `chat/own-words.ts`, `mcp-thoughts.ts`, `live/note-tool.ts`, `recall/truth-lines.ts`.
