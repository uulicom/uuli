# Drafts fill what Uuli knows and invent nothing

Decision (2026-12-06, @joshxpierce, from the blind runs): every draft in the user's voice (a chat's draft, finishing a piece they started included, Make something, and the reply Make writes to a picked message) keeps to four rules.

1. Only sourced details. A thing, place, event, memory or plan comes from the request or from what Uuli gives about the reader and the user. Nothing is pulled in from their other work to make it feel personal, and nothing is made up, a surname or a date included. Nothing is said about them that no line says (what they own, paid or rely on), and each fact keeps its state: something they are saving for is not something they own.
2. No guessed gender or relationship. Without a pronoun or the word for that person, a draft uses their name or "they", and "partner", never "fiancé" or "wife".
3. A finished piece, not a template. The user's own name is filled in from their records: the Mac account (with "This Mac" read), the reveal, or their git identity (with Code read). A [bracket] is left only for a fact the piece cannot do without, and one line says what it needs.
4. A reply or post others can read (a channel, a group, comments, a public app) carries nothing personal the user did not put in this request: no schedule, shifts, whereabouts, family, health, money or plans.

Why: testers saw invented details ("the tandem", "I now own a second-hand mini lathe", "I have paid for it"), guessed genders, "[your name]" and "[Fill in]" blanks, and a public Discord reply that gave the user's work days.

Code: `apps/core/src/lib/server/writing/rules.ts`, `writing/name.ts`, `drafts.ts` (`replyables`, `readByOthers`).
