Decision (2026-12-09, @joshxpierce, the durable fixes plan, P2, P3 and P9): what the user tells Uuli in a chat is kept by one tool call, `note`, and kept in their own words. The Mac reads no wording to decide what was told. A correction always shows under "What you told Uuli", linked to what it replaced. A style the user gives for one reader is used only for drafts to that reader.

Current scope: automatic personal notes require Learn from my chats to be on. With it off or unset, Keep as a note saves the selected message when the user clicks. Earlier notes remain reviewable.

Why: the Mac read the answer's lines (`Noted:`, `Learned:`, `[fixes n]`, `[doubt]`) and the user's message (two word lists) to decide what was told. Each round added words, and the next person used other words. An amount was left out by the rule itself. A correction removed a line and then showed nowhere. A style for the mechanic went into a note to a friend.

What holds:

1. **One note tool.** The chat's AI calls `note` once for each thing the user's own message tells Uuli: a fact of their life, a correction, who someone is to them, or how something should be written. Its fields are the contract's `NoteArgs` plus `did`, `changed`, `against`, `relation` and `style`. The prompt says only when to call it. The words it needs are in the tool's own field descriptions.
2. **Their words, as typed.** `because` must be the user's own words this turn: the consent gate finds it in what they typed, or the call keeps nothing. The Mac keeps `because` as the claim's words. Only a day said as "today" or "tonight" is written as its date. The AI's sentence is kept beside it only when it has every figure and currency sign of `because`; otherwise `because` is the sentence too.
3. **Not sure.** `sure: false` keeps the note unconfirmed. With `against`, the newer line that says otherwise, Uuli asks "Still right?" about that line.
4. **A fix names lines by number.** `fixes` gives the numbered lines it corrects. `changed` says what changed (a day, a time, not going, stopped), checked by code. A note never changes a list item: only a change does (`2026-12-09_your-list-item-has-one-state.md`). Beliefs keep their one writer, `truth/apply.ts`.
5. **Who someone is** goes to the one relation slot (`setRelation`, from `told`), never to a pattern on a line.
6. **A style** becomes a lesson with its reader (`effect.who`), and its card says "For Hal: …". Drafts to that reader follow it; drafts to anyone else never do. A style with no reader is for everyone.
7. **A correction always shows.** A told line that replaced one of Uuli's lines is listed under "What you told Uuli" with the line it corrected. A "not right" with no words of theirs is listed as corrected too. The belief on Memory says "You corrected this" with their words. Words told before still bind what they fix now.
8. **Gone:** the `Noted:` and `Learned:` line formats and their readers (a `Noted:` line a model still writes is taken off the answer unread), the `[fixes n]` tag grammar, the Learned schema, and the word lists in `keep-told.ts` and `chat/each-fact.ts` that chose which sentences were facts. The `Forget:` line stays until a tool replaces it.

Rule loosening beside the user's own lines (amends rule 3 of `2026-12-09_a-change-acts-on-your-own-words-and-can-always-be-undone.md`): a rule the user's tools listed this turn is not someone else's words. A list item is the user's own only when it came from them (`title_by` 'you': typed in the Add box, added in a chat, or made from a message they sent), read from the line or by the item's id. An item made from someone else's message stays their words, so a rule removed or narrowed beside it waits for a yes.

Replaces: the Noted lines of `2026-11-26_uuli-keeps-what-you-tell-it.md`, the Learned lines of `2026-11-23_uuli-learns-what-you-tell-it.md`, the tag grammar in `2026-12-07_one-truth-layer.md`, the catch-up of facts the AI missed in `2026-12-08_what-is-settled-in-one-chat-counts-in-every-chat.md`, and the fact words of `2026-12-08_only-a-fact-you-told-is-kept-as-one.md`.

Code: `apps/core/src/lib/server/live/note-tool.ts`, `noted.ts`, `learned.ts`, `live/rules.ts`; tests `apps/core/test/tell.property.test.ts`, `apps/core/test/rule-loosen-others.property.test.ts`.
