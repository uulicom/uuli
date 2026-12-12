# A draft keeps the other asks, and is saved as a file when asked

Decision (2026-12-08, @joshxpierce, eval 14 gap 3.8): a writing request in a chat keeps the file tools when "Let Uuli change files when you ask" is on. A piece asked for as a file is saved as one, the first time, and the answer says where. A draft that also asks for something else, such as a calendar move or a list item, gets both. This replaces `2026-12-08_a-draft-keeps-the-other-asks.md`.

Why: Noor, Arjun and Theo asked for a draft "as a markdown file I can edit", "as a document on my Mac" and "as a new file next to the old one". Each heard "I can't save files here", though their write switch was on: a writing request had no tools. Theo's half-done script was never read for the same reason. Earlier (eval 13), Ray's "move Sheila to 11:30, and write me a text to Sheila" lost the move, because "write me" made the whole turn a draft.

- **The other asks.** A request for a draft can also ask for an action. The AI receives the available list and calendar tools on the same turn and applies the usual consent rules. Words destined for the draft do not authorize an action.
- **Files.** With the write switch on, a writing request in a chat also gets the file reads (`list_folder`, `read_file`, `search_files`) and the write tools. Never messages, mail, pages or browser history. With the switch off, a draft with nothing beside it is asked with no tools, as before.
- **What the AI is told** (`DRAFT_FILE_RULE` in `ask.ts`): read a file the user names to work from before writing; when asked for a file, or to save or keep the piece, save the same piece with `write_file` or `make_document`, in the folder they name, else their Uuli Drafts folder; keep their own file when they say so; say where in one line. The write rule names the Uuli Drafts folder for every chat that may write (`writeRuleFor`, `draftsFolderFor` in `drafts.ts`).
- **When it lands** is decided as for any change, by the consent gate (`live/consent.ts`): a call whose `because` is the user's own words this turn lands at once with Undo; otherwise it waits for Apply.
- **Privacy.** When a rule covers the reader, the text a write tool puts in a file passes the same check as the piece in the answer (`WriteTurn.out`), and what it left out shows under the answer.
- **Saved once.** A draft asked to be saved "to my drafts" is saved whole by Uuli only when no write tool saved it this turn.
- **Finding a file by name.** A name search reads "-", "_" and spaces alike, and every word of the query in any order (`nameMatches` in `live/search.ts`): "release notes" finds `release-notes-2.4.md`.

Code: `ask.ts` (`gather`, `compose`, `answerQuestion`), `live/turn.ts` (`openTurn`'s `draft`), `live/writes.ts`, `live/consent.ts`, `live/search.ts`, `drafts.ts`. No new setting or schema column.
