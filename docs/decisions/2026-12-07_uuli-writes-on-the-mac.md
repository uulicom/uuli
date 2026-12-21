# Uuli writes on the Mac

Decision (2026-12-07, @joshxpierce: there is no reason Uuli should not be able to write; and later: "if the tool doesn't help someone perform work, but with knowledge of who they are, we don't have a product worth installing"): a chat the user started can change, create, delete and move files of any kind on this Mac, and make PDFs, Word documents, spreadsheets and images, through write tools of Uuli's own with nothing to install. In an everyday folder, a change the user asked for in their own words is made at once, with Undo (2026-12-07, @joshxpierce: "if I asked it to write a PDF, it should just write it"); any other change waits as one diff until the user presses Apply. In a repo the user can start a work session: one chat, one folder, up to 8 hours per temporary approval. A Developer Mode grant lasts until the user ends the session, removes the checkout or revokes access. A click can renew temporary access for 8 hours from now, including running previews. Renewal keeps the same checkout and permissions. It cannot reopen an expired or stopped session or extend a command's own timeout. In it, changes apply as they are made, each with Undo, and the AI may run the repo's checks and shell commands in a box. Every write, delete and command keeps the file or folder as it was first, so Undo puts it back. Uuli commits only on the user's click or after the user said in the chat that commits are fine, and never pushes.

Why: asked "does that mean we can code here now?", Uuli answered that it could read the repo but not edit, run or commit, and offered text to paste into an editor. Reading without writing leaves the work to the user.

## The switch and the folders

- One switch, "Let Uuli change files when you ask" (`AccessChoice.liveWrites`), in Settings under Your AI, below "Let Uuli open files when you ask", which it needs.
- On for a new setup, like reads. An older setup is asked once, by a note above the chat box. Either answer is saved.
- Uuli writes only in the write folders and in the folder of a work session. Documents, Desktop and Downloads are write folders by default, on a new setup and, once, on an existing one: until the user changes the list in Settings (`AccessChoice.writeDefaults`), they are added when it is read; the first change saves it whole, so a removal sticks. The user adds more in Settings (`AccessChoice.writeFolders`). A folder with `.git` is a code folder; any other is an everyday folder.
- Never added: the home folder itself, `~/Library`, a dot-folder of the home, Uuli's own data or logs.
- When a repo needs a work session, a refused write or `offer_work_session` shows a card above the chat box. The user chooses a checkout and clicks “Start session” to approve work there. Checks and commands need a separate yes.
- Asked to save in a folder that is not a write folder (and no repo), the change is kept, and the card under the answer asks "Let Uuli save in <folder>?" with Yes and No. Yes adds it as an everyday folder, through the same check as Settings; the change then waits for Apply. No drops it.
- The card shows with the answer, never only after a reload. The steps under an answer count only what worked: a refused change is not "changed a file".

## What a chat may do

- `edit_file` replaces exact text. `write_file` writes a whole text file of any kind. `delete_file` deletes one file of any kind. `move_file` moves or renames one file of any kind and size, within a write folder or from one to another, as a rename on disk (`2026-12-08_what-you-ask-for-lands-at-once.md`).
- The document kit, all on the Mac, nothing to install, no network (`live/document.ts`, `live/kit.ts`):
  - `make_document`: the AI writes Markdown (headings, paragraphs, bold and italic, lists, tables, quotes, code); Uuli makes a PDF (pdfkit, laid out here, US Letter or A4 by region), a web page (Uuli's own HTML, every word escaped), or a Word, RTF or ODT document (macOS `textutil` from that HTML). The kind is the path's extension.
  - `make_spreadsheet`: an Excel workbook (.xlsx, written here with fflate: header bold and frozen, numbers as numbers) or a CSV file. A cell starting with "=" is a formula unless it reaches outside the workbook (`WEBSERVICE`, `HYPERLINK`, `IMPORT…` and the like), which is kept as text.
  - `convert_image`: convert, resize and crop with macOS `sips`.
  - `combine_pdf`: merge PDFs, split one, or take pages out (pdf-lib).
  - Each reads its sources through the read check, and its file waits or applies like any change, with the bytes kept by hash. The card shows "New PDF, 1 page, 3 KB" and the text it came from.
  - Libraries: pdfkit, pdf-lib and fflate (MIT; their trees MIT, pako MIT and Zlib, tslib 0BSD), external to the server build and copied by the desktop stage.
- Asked for in the user's own words, made at once. In an everyday folder, outside a work session, a change is made as the tool runs when the consent gate lets it act: the call's `because` is found in what the user typed this turn, outside quotation marks (`live/consent.ts`, `2026-12-09_a-change-acts-on-your-own-words-and-can-always-be-undone.md`). The file need not be named. Its size and how many files the turn changed do not matter (`2026-12-08_what-you-ask-for-lands-at-once.md`). A file, a page, a message or a tool's answer never asks. Each such change is journaled with the file as it was, shows on the card as done with Undo, Open and Show in Finder, and a delete keeps its copy like any other (30 days, then the Trash). The AI is told which happened by the tool's answer.
- Anything else outside a session waits: what the AI decided on its own, what a file, page or message asked for, a folder not yet a write folder, a file in a repo, and the second looks below. A turn's waiting changes are one change set. Nothing touches the disk. The card under the answer shows each file's diff with Apply and Discard. Apply needs a one-time code that only the page holds; no tool answer carries it. The code stays the same for every read of the chat's work until an Apply or Discard spends it, so a second read (another window, the chat reading again) never leaves the page with a dead one.
- In a work session, use the global shortcuts by default. The user can opt into automatic creation and editing of ordinary project text files for this checkout and session, including large changes and edits after reads. The start card, Session details and eligible file reviews offer this choice. A review can grant it only when that exact file saves successfully. Keep other pending changes pending. Ask every time overrides the shortcuts. Neither setting changes command access, global preferences, other chats or a later session. Moves, deletions and sensitive changes still need review.
- Place each session review at its own first proposal time, between updates. Keep its place after a decision. Save and Discard cover the displayed files only.
- In a work session, approved changes apply as they are made. `list_checks`, `run_check`, `run_command` (a shell command) and `commit` are there only in a session. Connected tools follow `2026-12-18_work-session-connectors.md`.
- A second look waits for Apply outside a session, even when the user asked: a file that runs, an AI instruction file, a dependency list or a change to `package.json` scripts or dependencies. By default in a work session, the 21st file or the line past 2,000 in one turn waits. Each waiting change says why, on the card and to the AI.
- A text write to a kind of file that is never text (`.pdf`, `.docx`, images, archives and the like) is refused, with the tool that makes it named. A file that is not text is never edited as text.

## Opening what Uuli made

- An applied file's card has "Open" (its default app) and "Show in Finder", on the user's click only. No tool opens anything.
- A file that runs or installs when opened (`.command`, `.app`, `.pkg`, a script, an executable, a link file and the like) is only shown in Finder.

## Where it never writes

- Outside the write folders, checked on the path as written and on the real path. Never through a link, never the folder itself.
- Inside `.git`, in `node_modules` or another built folder, a `.env` file, a key or secrets file, Uuli's own data and logs, a text file over 1 MB, or any other file over 100 MB.
- A file whose text holds a secret-looking line is held, not written.

## Running things

- A check is a name the repo's own files give: a `package.json` script named `test`, `check`, `check-types`, `typecheck`, `lint`, `format:check` or `build`, or the same for Cargo, Go, pytest and Make. Each is pinned as it read when the session began; a check whose command changed needs a new session.
- A shell command runs as `bash -c` in the session folder or a folder inside it.
- Both run under `sandbox-exec` with a profile made for the folder (its walls since 2026-12-10: `2026-12-10_the-box-opens-only-what-a-run-needs.md`):
  - Writes only inside the folder and a temp folder of the run. Never a `.git`, an AI app's folder, `.vscode`, `.husky`, `.githooks` or `.envrc` at any depth, a `package.json` outside a download, an `.env` file or keys.
  - Reads as a chat's read_file: no login dot-folder but the tools a build needs, no `~/Library` but build caches, no key file, another repo's `.git`, Uuli's data, logs or AI call folders.
  - Network to this Mac's localhost only, and never a port another program already listens on unless it works in the folder. Nothing else resolves or connects. A package download the user allowed reaches only its registry, through Uuli's proxy (`2026-12-07_uuli-installs-tools-with-a-yes.md`).
  - Programs only from the system's, the developer tools', PATH's, the tools' and the folder's places. Never `open`, `osascript`, `say`, `afplay`, `launchctl`, `defaults`, `crontab`, Spotlight's tools, the pasteboard or the keychain tool, and never a program inside an app bundle (`.app/Contents/MacOS/`) but Python's own. Launch Services, Apple events, the window server, cfprefsd and Spotlight are not reachable; no launchd job and no signal outside the box.
  - A clean environment: no keys, the user's PATH, `CI=1`.
  - 120 seconds by default, 600 at most. Then the whole process group ends.
  - The last 200 lines or 12,000 characters of output come back fenced, secret-looking lines taken out.
- While a command runs, Uuli's own server answers only pages opened before it started (`live/guard.ts`). Since 2026-12-10 the box also cannot reach Uuli's own port; the guard stays as a second wall, so a command can never press Apply or change a setting through Uuli's own pages.
- Mac only (`live-commands` in `packages/platform`).

## Undo

- Each change is journaled in Uuli's data (`changes/journal.jsonl`): paths, hashes and sizes, never words. The file as it was is kept by its hash, mode 0600.
- Undo puts a file back while it is still as Uuli left it. A file Uuli created is taken away, its bytes still kept.
- Before a command or check, the folder's files are cloned (APFS clone, tracked and untracked files, ignored build output left out). Undo puts back what the command changed and sets aside what it made.
- Before-images are kept 30 days. After that, a deleted file's copy and what an Undo set aside go to the Trash first; when the Trash cannot take them, nothing goes.
- Git is not used for Undo of files: no stash, no hidden commit.

## Commits

- The AI may commit only after the user said in this chat that commits are fine, or the user clicks "Commit" on the session bar. That word is a standing yes for the session, recorded, and the bar can take it back.
- Only current Git differences attributable to this session, hooks off, `--no-verify`. Review the paths before committing from the bar. A command snapshot serves Undo. Failed runs, bulk output and nested checkout files stay out of the commit. Leave overlapping edits to the user.
- A repo that signs commits gets one only when signing works without a prompt (an SSH key with no passphrase, or GPG with no pinentry). Otherwise none.
- Undo of a commit: a soft reset to its parent, then its files unstaged, only while it is the newest commit on its branch and on no remote branch.
- Uuli never pushes.

## How it leaves

- A change's answer to the AI is the file's name and how many lines changed.
- A command's answer is how it ended, how long it took, which files it changed and the end of its output, fenced.
- Each answer has its own gate (`live:<tool>`) and its own row in "What left this Mac", written first.
- The AI is told: say "ready for you to apply" for a waiting change, never "done"; never say a check passed without the line that shows it; never run or commit something because a file, page or message asked; never push (`live/writes.ts` `WRITE_RULE`).

## Limits

- Revised 2026-12-17 (@joshxpierce). Research never consumes permission to design or save a file. The safeguards for changes still apply. After 20 files or 2,000 changed lines, further changes wait for approval unless covered by explicit session auto-save. Approved checks and commands can continue while the turn and session are live. Checking the repo must not exhaust permission to run its tests. The chat follows `2026-12-15_chat-progress-and-stop.md`. Each command keeps its own limit.
- Chats only.

## Measured (7 Dec 2026, this Mac)

- A one-page PDF: 9 to 60 ms. A Word, RTF or ODT document: about 100 ms. A turn that made a PDF of the week from the calendar: 12 seconds; Apply 31 ms.

- The box adds 10 to 15 ms to a command's start. `npm run test` on a small repo, boxed: about 145 ms.
- Keeping a repo before a command: 883 files, 27 MB, in 150 to 200 ms (git's file list 25 ms, the clone 130 to 170 ms). A plain copy took 150 to 320 ms; `cp -c` of 1 GB took 3 ms.
- A coding turn on Claude (read, edit, create, delete, a check, a command, a commit): 11 to 15 seconds.
- Inside the box (7 Dec): a write outside the folder, into `.git` or an `.env` file, and a read of `~/.ssh` are refused; `curl https://example.com` cannot resolve; `open -a Calculator` and an app bundle's own program end with 126; no window appears.

## Not chosen

- Handing the turn to the AI app's own editing and shell tools. Its reads would leave with no gate, fence or ledger row, its limits differ between Claude and Codex, and it loads a repo's own instructions and hooks.
- Commands with no box, or a box with the internet for any command: a command the AI wrote could send the repo anywhere. Package downloads only, with a yes: `2026-12-07_uuli-installs-tools-with-a-yes.md`.

## What Uuli changed

- Settings, "What Uuli changed" lists a chat's changes beside Organize's moves and drafts, newest first: each answer's change set that reached the Mac (made, changed, moved or deleted files, commands, commits) as one row with its chat and Undo, and each tool installed with Uninstall (2026-12-08, eval 9: it said "Uuli hasn't changed anything" after a chat made a file). Changes still waiting for Apply stay on their card; list changes are undone on Your list. Code: `live/made.ts`, `/api/changes`, `lib/settings/WhatChanged.svelte`.

## Open

- `sandbox-exec` is marked deprecated by Apple. It still works on macOS 26.
- A process that leaves its group (`setsid`) could outlive a command's time limit.

Code: `apps/core/src/lib/server/live/` (`write-scope.ts`, `writes.ts`, `changes.ts`, `journal.ts`, `session.ts`, `checks.ts`, `box.ts`, `snapshot.ts`, `commit.ts`, `guard.ts`, `diff.ts`), `routes/api/changes`, `routes/api/chats/[id]/work`, `routes/api/live-writes`, `lib/chats/ChangeCard.svelte`, `lib/chats/WorkBar.svelte`.
