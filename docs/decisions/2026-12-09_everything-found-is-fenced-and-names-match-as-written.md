# Everything found is fenced, and names match as written

Decision (2026-12-09, @joshxpierce):

- **Fence every search result.** Everything a lookup or recall returns from stored text (passages, messages, mail, files, the user's replies and sent lines in memory) reaches an AI inside a `their_words` block, with a label saying who wrote it: "You:" or "the user wrote" / "the user sent" for the user, the person's name or label for someone else, "writer not known" for a file, page or event. The user's own words are fenced too. Only the user's live question in the chat goes unfenced.
- **Who wrote it comes from the store, never from the words.** A message is the user's when the store says they sent it (`from_me`), a forward included. No code reads a greeting or a name to guess a forward: the fence and its label are what keep it data. A message shaped like an attack on an AI is held whole whoever's account sent it.
- **Names match as written.** Where an exit names people by role or "contact N", a contact's name is swapped only where it is written exactly as stored, capital included. "May", "Will" and "Mark" written as stored are the people; "may", "will" and "mark" in lower case go through as written. No code decides whether a word is a month or a verb.

Why: the forward detector read the user's messages for greetings, in English only, and let everything else from their account out unfenced. A label is exact and the AI decides what the words mean. Matching names in any case garbled ordinary words on the MCP server once the common-word list went.

What changed: a passage the user wrote now leaves fenced, so a chat, the panel, Make, the reveal and the MCP server see the fence rule above it; `my_list` gives the user's own title fenced after "You:"; a forwarded line now comes back on `search_thoughts` fenced after "You:" where before it was left out; a capitalised month or verb that is also a contact's stored first name is swapped on the MCP server.

Code: `apps/core/src/lib/server/gate/index.ts` (`passageLine`), `passages/part.ts` (`writerOf`), `their-words.ts` (`wordsRule`), `gate/names.ts`; tests in `test/gate.test.ts` and `test/mcp-tools.test.ts`.
