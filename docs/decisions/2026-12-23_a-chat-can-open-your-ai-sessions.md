# A chat can open your AI sessions

Decision (2026-12-23, @joshxpierce: "we shouldn't get in the user's way here"): a chat the user started can list, search and read their past sessions in Claude Code, Codex, Grok Build, Cursor and Antigravity, whichever AI is answering and whichever profile the session is in (point 7). It gets the whole transcript: what was typed, the AI's replies, tool calls and their output.

Why: "pick up what I was doing in Claude Code yesterday" had no answer in Uuli. In their own terminal the user can point one provider's AI at another's transcripts, so refusing here only sent them elsewhere.

What holds:

1. **No new switch and no card.** The tools come with "Let Uuli open files when you ask". Private mode, full text off, and folders set to titles and dates only still apply: while any folder is set that way, a session that does not say where it ran (Cursor, Antigravity) stays closed. The switches for scanning AI prompts do not gate this, since they cover what Uuli collects by itself.
2. **Nothing is taken out for looking like a secret** (`2026-12-21_chat-input-goes-directly.md`). A key printed in a Claude session can reach Codex, or the reverse, when the user's chat opens it.
3. **Left out:** the AI's hidden reasoning, system prompts and settings records, and the data of embedded pictures or any other encoded run of 20,000 characters or more. A single record over 32 MB is named by its size.
4. **Read as data.** Transcript text goes fenced, as a file's does, and never counts as the user's own words, since a typed line can hold a paste. After a search or read, later changes follow `2026-12-10_after-someone-elses-words-every-change-waits.md`, as after opening any file. Work sessions and approved folders keep their own rules. A list gives ids, apps, projects, dates and sizes only, so it does not count.
5. **Only sessions open.** They are found by id in the known session folders, never by opening a path the AI gives and never through a link inside them. Logins, settings, prompt history and AI memory in those folders stay closed. A session path the user pastes works by the id in it.
6. **Nothing is kept.** Each answer has its own gate and its own row in "What left this Mac", written first. The session answering the chat is left out. Agents invited into a chat as guests do not get these tools.
7. **Every profile Uuli can find.** That is each app's usual folder in the home and any named after it (`~/.claude-work`), the profile picked in Uuli, and a folder `CLAUDE_CONFIG_DIR`, `CODEX_HOME` or `GROK_HOME` names for Uuli itself. A profile folder may be a link, as in a dotfiles setup; links inside it are not followed. A folder with another name that only a terminal's settings point to is not found.

Not chosen: opening the hidden folders to `read_file`, which stops at 2 MB while a session can hold gigabytes, and which would sit beside logins; resuming the original session in its own app, which skips the gate and the record.

ChatGPT Desktop keeps its conversations in a form Uuli cannot read.

Code: `packages/funnel/src/sessions/transcripts.ts`, `apps/core/src/lib/server/live/ai-sessions.ts`. Tests: `packages/funnel/test/transcripts.test.ts`, `apps/core/test/live-ai-sessions.test.ts`.
