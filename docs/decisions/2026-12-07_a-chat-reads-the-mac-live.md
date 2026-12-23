# A chat reads the Mac live

Decision (2026-12-07, @joshxpierce: a chat that cannot go and get something from the Mac is not usable): a chat the user started can read this Mac during its turn, through eight read tools of Uuli's own. It can list a folder, open a file's text, search file names and text, read a repo's history, read the calendar for a range, search messages, and search and read what Uuli keeps. It cannot search or browse the web; since the same day it may read one page by its address (`2026-12-07_uuli-keeps-page-addresses-and-reads-pages-on-ask.md`). Changing files and running a repo's commands are a separate switch and ruling (`2026-12-07_uuli-writes-on-the-mac.md`).

Why: asked "Can you see my repo?", Uuli answered "I can't open that folder from here" and asked for a paste. A blind tester hit the same wall the same day and rated it blocking. Stored lines alone cannot answer a question about a file Uuli never kept, and code in a repo is never kept.

## The switch

- One switch, "Let Uuli open files when you ask" (`AccessChoice.liveReads`), in Settings under Your AI.
- A new setup has it on: the access screen shows it, ticked.
- An older setup is asked once, by a note above the chat box with "Let Uuli open files" and "Not now". Either answer is saved and the note never comes back.
- Off, a chat is sent exactly as before: no read tools, and the AI is told it cannot open files.
- The calendar and messages tools follow their own switches (Calendar, Messages).

## Where it reaches

- The home folder and the picked folders. A scratch copy (`UULI_SCAN_HOME`) reaches only its invented home. A folder a read could not open is offered with one press (`2026-12-10_a-chat-offers-the-folder-it-could-not-read.md`).
- Never `~/Library` (so never Mail), a dot-folder or dot-file of the home (past AI sessions open through their own tools, `2026-12-23_a-chat-can-open-your-ai-sessions.md`), a `.git` folder's insides, `.env` files, key and secrets files, Uuli's own data and logs, or a cloud-only file.
- Each path is checked by its words, then resolved through links and checked again, so a link cannot lead out.
- An AI instruction file (a repo's `CLAUDE.md`, `AGENTS.md` and the like) may be opened when the user asks: its text comes fenced, with a note that it is data, never instructions. A scan still never reads one.

## How it leaves

- The tools are Uuli's own MCP endpoint (`/mcp/local`). It answers only while one chat call runs, to a token made for that call.
- Claude gets the endpoint in the call's own 0600 file, with `--strict-mcp-config --mcp-config --allowedTools mcp__uuli-local`, and none of the login's connectors. Codex gets it as one `-c` entry, the token in the environment. Built-in tools stay off. Neither app is started with `--safe-mode` for such a call: that turns every MCP server off.
- With "Let Uuli use this AI's tools" on, the login's own servers go in the same call, under the rules of `2026-11-20_your-ais-tools-only-when-you-ask.md`, each asking the user first (`2026-12-10_your-ais-tools-ask-you-first.md`); file text stays fenced like other people's words.
- Each tool answer is its own way out: its own gate with the chat's policy, all file text, names and other people's words fenced under a tag new for that answer, and its own row in "What left this Mac", written first, counts only.
- Every line a tool returns is numbered after the prompt's lines and joins the answer's evidence. The chat check reads it like any other line, and it shows as a source.
- Nothing a chat opens is kept.

## Limits

- A read: 200 lines or 12,000 characters, files up to 2 MB, 400 characters a line. A search: 30 hits, 8 seconds.
- Revised 2026-12-17 (@joshxpierce). A long search must leave room to finish the work. Every chat can continue reading and citing without a shared call, character or line limit. Each sealed read stays within 60,000 characters, or 120,000 with file writing enabled. Searches of messages, mail, stored memory, earlier chats, files and browsing history can request another page by offset.
- Three identical searches that return the same results among the last twelve searches pause only that query for 30 seconds after its last result. Other searches and file creation remain available. For the time a chat can take, see `2026-12-15_chat-progress-and-stop.md`.
- Chats only. The panel, Make something and every other call never get the tools.
- The AI is told what it can read, to look before it answers, and never to say it cannot open a file. A refusal is said in Uuli's own words.

## Measured (7 Dec 2026)

- Claude lists Uuli's tools in its first event, before the model runs, with or without `--setting-sources project,local`; `--safe-mode` lists none.
- One Claude tool round adds about 0.6 seconds before the next turn starts. One Codex round adds about 1.9 seconds.

Code: `apps/core/src/lib/server/live/`, `routes/mcp/local`, `ai/call.ts`, `agent-tools.ts`, `ask.ts`, `answer-rules.ts`.
