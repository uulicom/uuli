# @uuli/funnel

Reads this computer into `RawItem`s (contract: `@uuli/contract`), decides what the guardrails keep, hide or drop, and tracks what changed between scans. Read-only, local-only, no network.

Dependencies: Node built-ins, `@uuli/platform` (capabilities, PATH and tools, SQLite reads; see `packages/platform/CLAUDE.md`), `unpdf` (offline PDF text), the macOS command-line tools on the Mac, and Windows PowerShell on Windows (`powershellJson`: one fixed script per reader, JSON out, never user text in). A scanner or reader the capability table marks unavailable is skipped or returns its empty value.

Items with long text set `body` and use `kind: 'doc'`, `'prompt'`, `'commit'`, `'page'` or `'search'`. The pipeline guards and clusters bodies on this Mac and never stores or sends them. A body never appears in `label` or `text`, except a commit's label: its subject cut to 80 characters.

## Public API (`src/index.ts`)

- `runScan(choice, onProgress, opts?)`: runs the chosen scanners in parallel, each under `SCANNER_TIMEOUT_MS` (180 s). Reports `start`, then `done`, `partial`, `skipped` or `error` per source. Never throws because one scanner failed.
  - A scanner names a part it could not read with `ctx.missed(part, why)`; it then ends `partial` with those parts in `missed`.
  - It rejects without `opts.home` in a sandbox (`isSandboxed`: under `node --test` or `UULI_SANDBOX=1`) or under the eval (`UULI_SCAN_HOME`), so a default home never reads this Mac by omission.
  - `opts.messages`: messages the caller already read, so the messages scanner opens no database.
  - `opts.now`: the scan's day. The browser, git, files and messages readers read nothing dated after it.
  - A scanner unavailable on this system (`available(kind)`) is reported `skipped` with the reason. On the Mac every scanner is available.
  - `opts.scanners`, `opts.timeoutMs` and `opts.os` are for tests.
- `runScanOffThread(choice, onProgress, opts?)`: the same scan on a thread of its own (`scan-worker.ts`), so long reads never stop the server answering. `opts.messages` may be a promise, so the other scanners start while the caller still reads. A test that swaps scanners or the system, or runs under `node --test`, scans in place.
- `detectAgents()`: finds `claude` and `codex` on the login-shell PATH, their versions, profiles (`~/.claude*`, `~/.codex*`) and accounts (Claude: email from `claude auth status --json`; Codex: sign-in method only). The welcome requests `foldersOnly` to list profile folders without starting the CLIs. In a sandbox it lists paths and profiles but starts neither CLI, since a CLI may read the real Keychain whatever HOME says; version and account are then null. Reading another home (an invented person's), each login check runs with that home and its profile folder (`accountEnv`), so it never names the account of whoever runs the copy.
- `BUILTIN_GUARDRAILS`, `BUILTIN_KEYWORDS`, `decide(item, rules)`, `isCredentialFile(item)`: see Guardrails.
- `rulesFor(purpose, stored)`: the rules a guard call checks: only the secrets check (the built-in `credentials` rule), when it is on. With no saved switch only `credentials` is on (`BUILTIN_ON_BY_DEFAULT`, `switchedOn`; `docs/decisions/2026-12-06_topics-start-off-so-uuli-can-help.md`). The user's own rules and the other built-in topics are topics their AI applies to what it writes for someone, never words matched here (`docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md`).
  - `scan` and `day`: the secrets check, as never-store.
  - `say` (what leaves the Mac): the secrets check, as never-say.
  - `writing` (the user's own words kept as written): credentials always, as never-store.
  - `organize`: credentials whatever the switch says.
- `credentialName(name, bytes?)`: the file-name check `isCredentialFile` uses.
- For a chat's read tools in `apps/core` (`lib/server/live/`): `extractText` and `readableKind` (a document's text, as the documents scanner reads it), `AI_FILES` and `aiWritten` (what an AI writes, which a scan never reads and a chat opens only fenced), `inTitlesOnly` (a path in a folder set to titles and dates only, which the writing study skips), `gitEnv` (git with no user config or prompts).
- `decideText({ text, handles }, rules)`: keep, hide or drop for text that is not a scanned item (a calendar title, a window title, a message). Handles (a sender, a calendar, a folder) match like the text. `decide` and `decideText` share one decision loop.
- `itemId`, `fingerprint`, `diff(previous, items)`: stable ids and change tracking. The fingerprint counts label, text, weight, date and facts, plus a hash of `body`, so a rename or an edited document is a change. Changing what it counts makes every stored item a change once.
- `isBrowserBundle(bundle)`: true for an app of a family declared in `scanners/browser.ts` (`BROWSERS` and the others), its base id or base id plus a dot and more, any case; helper processes count. A browser's window title is the page, so the watcher and the panel (`panelInputs` in `apps/core`) gate titles by this. An undeclared browser is not recognised.
- `countedSql(copy, browser)`: the SQL condition (visits aliased `v`) for a visit to count as the user's own. The watcher's pages reader (`readVisits` in `apps/core`) uses it, so the day and the scan agree.
- `looksSecret(text)`: any credentials keyword (password, token, API key and the rest of the list), known key shapes and long random strings; drops AI prompts. A line that names a secret is held with a value beside it or not.
- `credentialMatch(text)`: the rule and local editor offset for a direct input warning. A key idea behind a plan and a calendar year in software discussions are ordinary prose. A labelled code or another key location in the same message is still held.
- `looksLikeAccessCode(text)`: a gate, door or alarm code with digits, a PIN, a key safe or lock box, or where a key is hidden (a spare key only with its place: "bring the spare key" is not held). The core's gate holds these under credentials on every exit; storage is unchanged.
- `looksLikeOneTimeCode(text)`: a sign-in or verification code (a code word beside a code-shaped number, or "use it to sign in"). The core's door keeps these out of messages and alerts.
- `SCANNERS` (record by kind), `describeSources()` for the access screen, token helpers.

## Scanners (`src/scanners/`)

The signals life buckets are found from (`docs/decisions/2026-12-04_uuli-finds-the-parts-of-your-life.md`):

- **git:** each repo's `owner` and `host`, from its own `.git/config` (`remoteOwner`; a worktree's `gitdir` is followed).
- **browser:** `browser-profile` items, one per Chromium profile the person named or signed in to, from the browser's `Local State` (`profileNames`; a name the browser gave itself is marked there, `is_using_default_name`). Each has its name, account, domain and active minutes.
- **calendar:** each calendar's `account`, from Calendar's `Store` table. A database without that table reads as before.
- **system:** `place` items, the person's own addresses from their own card in Contacts (`readOwnAddresses`: the card named as the Mac account's full name). These are read only with Messages on, and each address's text says "address", so the built-in "where you live" rule holds it.

Tests: `test/life-signals.test.ts`.

`ctx.deep` carries the user's switches (`documents`, `searches`, `aiPrompts`, `aiTurns`, `fullDisk`, `messages`, `calendar`, `mail`), all false unless the access screen turned them on. "FDA" means read only when `fullDisk` is on; a refused read is logged as skipped or named as missed, never an error. A scanner with nothing it may read throws `ScanSkipped`.

- **apps**: every app in /Applications, ~/Applications and /System/Applications with Spotlight use count, last used and category (`facts.category`), plus one `app-category` item per category.
  - Recent work by name (`recents.ts`): VS Code, Cursor, Windsurf and VSCodium folders, Bambu Studio projects, DaVinci Resolve project folders, Slack workspace names.
  - Creative tools (`creative.ts`): one `creative-app` per installed creative app, one `creative-recent` per recent project name from the app's own prefs (Premiere's only when Documents is picked), one `creative-work` per format with files changed per month for 12 months (`mYYYY-MM`), 90 and 30 days, active weeks and last activity.
  - FDA: the system's and Office's recent-documents lists, App Store Slack, Screen Time from knowledgeC (`knowledge.ts`), else Biome (`biome.ts`).
- **system** (`machine.ts`): model, chip, memory, macOS, locale, Dock, account name; Desktop count when picked; devices from `system_profiler`, each typed as Bluetooth reports it (`deviceType`), else "device", never from its name; login items (LaunchAgents file names); shell alias and function NAMES; Keyboard Maestro group and Raycast script names; Focus mode names when readable.
- **tools**: Homebrew leaves and casks, editor extensions, font count, Steam games, about 150 allowlisted CLIs on the login PATH (`cli-tools.ts`), global npm packages (`npm ls -g --offline`).
- **git**: repos up to five levels under picked folders.
  - Your commit: its email is the repo's commit email (own config, else global) or a no-reply email under that name (`src/util/git-commits.ts`, shared with the writing reader). Only branches, remote branches, tags and HEAD are read, never the stash.
  - Per repo: your commits over 90 days with `firstCommit` and `lastCommit` (a repo with none of yours has only `lastCommit`, by anyone), `firstAt`, hour and weekday rhythms (`git-hours:<path>` your own commits, `git-agent-hours:<path>` those made with an AI agent, `git-weekdays:<path>` all; labelled with the repo so the door hides them with it), lines your non-merge commits added and removed and their top folders (`linesAdded90d`, `linesRemoved90d`, `topFolders`).
  - Commits made with an AI agent: the log reads each commit's `Co-authored-by` trailers beside its subject (`LOG_FORMAT`; git before 2.22 prints that placeholder as it is, so the whole message is read instead, `LOG_FORMAT_OLD`), and a commit is the agent's when a co-author is an AI (`aiCoAuthor` in `src/util/git-commits.ts`, the names `aiWrittenCommit` reads). Still "N commits by you"; the repo adds ", M of them with an AI agent" and `agentCommits90d` when M > 0, and each such commit item has `facts.agent`. `docs/decisions/2026-12-08_an-agents-commits-are-counted-apart.md`.
  - For the top 20 repos: languages and dependency names (`code-facts.ts`); `language` totals.
  - Up to `MAX_SUBJECTS` (2,000) `commit` items, subject as body, merges left out, text naming the repo path so a rule that hides the repo hides them. Past the cap they are spread, not cut newest first (`spreadByWeek`): each repo keeps a share of every week of the 90 days, the user's own commits apart from the agent's, so a burst never pushes out older weeks. Counts and rhythms see every commit.
  - Copies of one history (same first commit) are one repo item, each commit counted once.
  - Missed, with no item: a repo git cannot read (`timeout` when git ran out of time), a picked folder that cannot be listed or cloud-checked, a folder inside that cannot be listed. A repo whose `.git/HEAD`, `.git/index` or a pack file is cloud-only is never run (`findRepos`).
- **agents**: counts and modified times of Claude Code and Codex session files (30 days by last write, busiest hour by creation). `agentSessions(items)` gives the total, each agent once. With `aiPrompts` and `aiTurns` on, a Claude project's `turns30d` and `prs30d`.
  - `aiPrompts`: the first typed prompt of each top-level session of the last 60 days (`prompts.ts`), cut to `PROMPT_CHARS` (500), dropped if `looksSecret`. SDK-started sessions are skipped. A Claude app session another program steered or started, or one with no record, is skipped; only `claude-code-sessions/*/*/local_*.json` is opened, and only `cliSessionId`, `steeredByRemoteClient` and `spawnedFrom` are kept.
  - `aiTurns` as well: `readTurns` gives each session's typed turns joined by `TURN_SEP`. A turn over `TURN_MAX_CHARS` (2,000) or that looks secret is counted and skipped; every other turn is kept as typed, however short.
- **browser** page rows (`readPage`): a page is kept with its whole title, as the browser showed it, and its address; no code reads a title for what it means. A social post keeps only its words, by the platform's own title format (`quotedPost`); a Spotify playlist drops its maker. A title holding a key or a sign-in code (`looksSecret`, `looksLikeOneTimeCode`) is held as `sign-in`, before anything is stored (`docs/decisions/2026-12-09_a-page-is-never-dropped-for-its-title.md`, `2026-12-09_a-scanner-keeps-what-it-reads-as-it-is.md`). `historyRow` gives a chat's `search_history` a page, a search, or why a row is held (profile, private, sign-in, untitled), so it is counted.
- **browser**: every amount is active minutes, not visits (2026-12-08): the distinct minutes with a visit, so a site that loads a new URL every few seconds weighs its minutes (`minuteOf`). Sites over 30 days, summed across browsers before the top sites are cut, with minutes per month over 180 days; each Chromium browser's minutes by hour; one `platform` item per consumer platform; bookmarks with folder names. A synced visit or a redirect hop is not counted (when the history has those columns). Never a private person's name. Browsers by system: `browsersOn`; Safari on the Mac only.
  - `searches`: page titles over 180 days, search queries, minutes on profiles as a count, each page's minutes per month and hour (`hHH`, only hours with visits), each minute once across every URL with the page's title, and `dwellMinutes` (Chromium only). A page weighs the larger of its minutes and its `dwellMinutes`, never both, for the `PAGE_CAP` cut. Safari's titles and hours need FDA.
  - Each page and search with visit times also has `weeks` (local weeks with a visit, Monday first) and `first` (the first visit's day), and a search its times per month (`mYYYY-MM`), so the reveal can tell a habit of months from one busy night. Chromium's keyword record gives every visit's time too. `docs/decisions/2026-12-08_the-reveal-weighs-habits-over-one-night.md`.
  - Each page keeps the address of its latest visit as `facts.url` (`web.ts` `pageAddress`): host, path and query, without a login, `#`, tracking parts, or a query part or path piece that looks like a key, a code or a sign-in. None for a search, a profile, a comms site, a post on X, Threads, TikTok, Facebook or LinkedIn, or an `@handle` path (`keptAddress`). `web.ts` `pageText` turns a page's HTML into readable lines for the chat's `read_page`. Decision: `docs/decisions/2026-12-07_uuli-keeps-page-addresses-and-reads-pages-on-ask.md`.
- **files**: names, types, sizes, dates and download sites in picked folders (depth 1, Documents depth 2); media facts on file items (`durationSec`, `width`, `height`, `device`, `authors` count) and `media` and `camera` totals. From Spotlight on the Mac; on Windows from the Mark of the Web and the Windows Search index (`file-details`).
  - `documents`: document text (`documents.ts`), up to `MAX_DOCS` (1,500), first 20 KB each, one `doc` item each. See Document rules.
- **screenshots**: Spotlight counts only (`mdfind -count`): total, 30 days, per month over 24 months, by capture type. No file or path is read.
- **music**: now playing, only if Spotify or Music already runs; the Apple Music library (`music-library.ts`, Library.musicdb decoded in memory): artists, albums and genres with plays; Spotify's cache (`artist` items with `recentPlays`, `saved`); a Spotify data export in picked folders; one `music-library` item per provider; installed music apps as `music-app`; Podcasts shows. FDA: artists from knowledgeC's now-playing history.

### On Windows

`src/scanners/index.ts` picks a reader from `src/scanners/windows/` where Windows keeps the same facts elsewhere. Each emits the Mac's item kinds: names, counts and dates only.

- apps (`windows/apps.ts`, one PowerShell run): the Start menu (`Get-StartApps`), publisher and install date from the uninstall registry keys, launches from `UserAssist` (ROT13 names, run count at byte 4, last run at byte 60). A last run within six months means in use, since Windows often leaves a Store app's run count at 0. The only category is `games`. Recent work from `AppData\Roaming` and the names of `Recent\*.lnk` (never the shortcut's target).
- tools (`windows/tools.ts`): the shared scanner with Windows command names (`commandName`, `findTool`), plus Scoop, Chocolatey, Steam libraries and the user font count. Never winget: `winget list` refreshes over the network.
- system (`windows/system.ts`, one PowerShell run): maker, model, processor, memory, version, locale, devices from one `Win32_PnPEntity` query (typed "device": Windows reports no type), `Run` key names and Startup shortcuts as login items, taskbar pins as the Dock, PowerShell alias and function NAMES (`powershellNames`). The Desktop count reads `userFolder('desktop')`.
- files (`scanners/files.ts`): a download's site from its Mark of the Web (`downloadMarks`, `siteFromUrls`, domains only, as the Mac's `kMDItemWhereFroms`); media facts from the Windows Search index (`indexedDetails`, kept by `keepMedia`). A folder outside the index has no details; a cloud-only file gets no site; unreadable marks are counted in the log.
- screenshots (`windows/screenshots.ts`): image counts in `userFolder('screenshots')`, by modified date. No kinds item. Without the folder it skips with the reason.

### Messages and calendar (off until their switches are on)

- `src/messages/read.ts`, on the Mac, each database opened read-only (`mode=ro`, WAL included):
  - `readIMessage`: `~/Library/Messages/chat.db`; text from `text`, else decoded from `attributedBody`. A received line whose handle Contacts holds is marked `contact` (so is a WhatsApp one-to-one, by the number in its chat id); core reads it to tell a known sender, by handle only.
  - `readWhatsApp`: `ChatStorage.sqlite`, text messages only. `handleKey` strips `@s.whatsapp.net` or `@c.us` so a one-person chat meets the same person's Messages chat on the last ten digits. `identityKey` gives a `phone:` key only to a handle that is a phone number (at least seven digits), so a name or business chat links no one.
  - `readAlerts`: Notification Center's `usernoted/db2/db`, chat apps only (`ALERT_APPS`); never Mail, and never Messages or WhatsApp, which come from their own stores.
  - `loadContacts`: every AddressBook source, phone numbers (last ten digits) and emails to a name and `card` (the card's hash), so one card's handles are one person. `readContacts` also says how the read went (`read`, `empty`, `denied`, `unreadable`, `missing`), so a Mac whose cards are elsewhere is said.
  - Options: `after` (row cursor) or `rows`, `since`, `until`, `limit`, and the home folder. With `until`, a row dated later is still read and counted in `last` but returned in `held`, since apps number rows by thread, not date; a read by `rows` returns it once its time comes. Messages and WhatsApp also take `newestFirst`, `below` (rows under a row), `before` (a time) and `orAfter` (rows above a cursor whatever their date), and give `low` and `count`.
  - `readDown`: newest first in batches of at most `BATCH_ROWS` (20,000), each its own query under its own time limit, each below the last, until none is left or a `max`; a failed batch keeps what the batches above it read (`low`). A long history's recent days are never crowded out: oldest first with a cap of 100,000, 300,000 messages in a year reached none of the last 90 days (`test/messages-newest.test.ts`).
- On Windows only chat app alerts are read: `readWindowsAlerts` reads `WINDOWS_NOTIFICATIONS_DB` from a copy (`withCopy`), never in place. Toasts from `WINDOWS_ALERT_APPS` only; only the first binding's text lines (`toastLines`), never tag, group, launch arguments, images, buttons or attribution. The cursor is the notification `Id` (`windowsAlertCursor`). `imessage`, `whatsapp` and `contacts` are Mac only. Tests: `test/alerts-windows.test.ts`.
- `src/calendar/read.ts`: `readCalendar` (one row per occurrence from Calendar's cache, cancelled and declined marked; `invited` when someone else organised it, so its title is their words, and for every event when the organiser columns are missing; all-day events via `allDaySpan`), `eventDay`. An event's title is kept as it is; no code reads it for a kind of time.
- Scanners `messages` (per app, the 25 conversations you are most in plus at least each app's 5 busiest (`busiest`), so one app never takes every place, up to 3,000 bodies for topics labelled only by app; reading its own databases, the whole 90 days newest first by `readDown`) and `calendar` (the week's shape, repeats, calendars, what is coming, titles for topics; what is coming is each one-off and every time a repeat falls in the next two weeks, so a week's plan holds them all). Both skip unless `deep.messages` or `deep.calendar` is on. Given `ScanContext.messages`, the messages scanner reads no database. On Windows `messages` reads chat alerts alone and says so; `calendar` is Mac only. Names stay in memory; the reveal's summary says a person as `gate.name` in `apps/core` allows. Tests: `test/messages.test.ts`, `test/calendar-upcoming.test.ts`.

### Mail (off until its switch is on)

`docs/decisions/2026-12-07_uuli-reads-mail-with-a-yes.md`. On the Mac only (capability `mail`), Full Disk Access.

- `src/mail/read.ts` `readMail(home, opts, contacts)`: the newest `~/Library/Mail/V<n>` with an index (`mailRoot`; a refused folder is `denied`), headers from `MailData/Envelope Index` read-only (`messages`, `addresses`, `subjects`, `mailboxes`, `recipients`), each mail's `.emlx` found under its mailbox (`boxOf`, `emlxTail`: `Data/<thousands, digits reversed>/Messages/<row>.emlx`, or `.partial.emlx`). The same options and result as the messages readers (`after`, `rows`, `since`, `until` with held rows, `limit`). A mail is a `Msg` with `app: 'Mail'`, id `mail:<row>`, `subject`, `bulk` and `attachments` (names only). With `attachments: true` ("Read attachments" on) a mail also has `attached`: the text of each PDF or Office file in its own file (`mailFiles`, then `attachments.ts` `attachmentText`), for the newest `ATTACHED_MAILS_PER_READ` (25) mails with files, at most `ATTACHMENTS_PER_MAIL` (5) each (`docs/decisions/2026-12-09_a-mails-attachments-are-read-only-with-their-own-yes.md`). A received mail also says how it reached the user (`howAddressed`, from `recipients`: `addressed` `to`, `cc` or `none` for a list or Bcc; `group` when it went to anyone else too; the user's own addresses are those that sent mail in Sent) and `contact` when Contacts knows its sender. Conversation: the sender's address, or for sent mail its first recipient's. `headersOnly` opens only each file's first 16 KB, for the bulk mark.
  - Never read: Junk, Trash, Drafts, Outbox (`neverRead`), a mail marked deleted. Sent: a Sent mailbox (`isSent`) or an address that sent mail there.
  - Bulk (`isBulk`: List-Unsubscribe, List-Id, Precedence bulk or list, Auto-Submitted): no `sender`, so it names no person.
- `src/mail/mime.ts` `parseMail`: headers folded, encoded words decoded (`decodeWords`), base64 and quoted-printable, charsets through `TextDecoder`, multipart walked (at most 200 parts, 8 deep, 2 MB), the plain part preferred, else HTML as text (`htmlToText`), attachments named and never decoded except by `mailFiles` (a PDF, `.docx`, `.odt`, `.rtf` or `.xlsx` by name whose first bytes are that format, up to `ATTACHMENT_MAX_BYTES` decoded; never a picture), quoted replies, forwarded headers and the `-- ` signature trimmed (`trimQuoted`).
- Scanner `mail` (`scanners/mail.ts`): headers only, 90 days: one `mail-app` item (counts, sent, bulk, people), one `conversation` item per person written with most (bulk left out), and subjects of personal mail as topic bodies labelled "Mail message". Skips unless `deep.mail`; refused, "Needs Full Disk Access to read Mail".
- Tests: `test/mail.test.ts` and `test/mail-attachments.test.ts`, on stores written by `tools/persona-env/mail-store.ts`.

### The user's own words

`src/writing/read.ts` feeds `apps/core`'s writing corpus; nothing here stores or sends. Only text the user wrote:

- `ownCommits(home, folders, since, cap)`: full messages of commits they authored, counted as the git scanner does (with `HOME` set to the given home), merges and AI-written commits (`aiWrittenCommit`: a `Co-authored-by` trailer naming an AI, `aiCoAuthor`; the message's words are never read for it) left out, trailers removed. Past `cap`, spread over the weeks and repos as the scanner's subjects are (`spreadByWeek`).
- `ownFiles(folders)` and `readOwnFile(file)` (`voice-study-documents` capability; empty on Linux): Markdown, text, Word, RTF and ODT documents a system can read, and `.srt`, `.vtt` or `.txt` captions beside a same-named video.
  - Never: PDF, Downloads, a repo, `node_modules`, an app, an AI's file (`src/util/never-read.ts`), a README, licence, changelog or contributing guide, a cloud-only file (`cloudOnly`), or a downloaded file.
  - Downloaded on the Mac: a `kMDItemWhereFroms` or quarantine attribute. On Windows: a Mark of the Web with any zone but this computer or any address (`isDownload`), or a mark that could not be read (left out and counted, since someone else's words kept as the user's is the worse mistake). A file with no mark is the user's own; so is one unpacked by a tool that drops the mark, unlike on the Mac.
  - Never a file or folder whose whole name (less its extension) is `.env`, `secret(s)` or `password(s)`, or `.env.<anything>` (`secretsPath`); a name that only holds the word is read, and its passages are guarded like any other.
  - Documents become passages of 200 to 900 characters (`passages`), every paragraph kept as written, however short; Markdown headings and fenced code are left out by their format. Captions become spoken passages (`captionText`, `spokenPassages`): cue numbers, times, tags and bracketed sound cues out, the words as said. `filePrefix` names a file's pieces so a changed file replaces them.
- Each piece carries `app`, `conversation`, `conversationName` (from Contacts for a one-to-one chat), `group` and `nativeId`.
- `scrub` replaces email addresses, phone numbers, long numbers and links before anything is kept. Tests: `test/writing.test.ts`.

### Whole AI sessions and AI instruction files (development reader)

`src/sessions/`, for learning how the user works (`docs/decisions/2026-11-27_uuli-learns-how-you-work-from-your-ai-sessions.md`). The dry-run script and tests exercise this reader. The shipped app does not turn whole sessions into preferences. The separate AI prompt collection switches cover only the user’s own prompts.

- `readSessions(home, { since, from })`: every top-level Claude Code and Codex session file (`sessionFiles` in `scanners/prompts.ts`), eight at a time.
  - A session a program started is not read at all: Claude Code's `entrypoint` other than `cli` or `claude-desktop` (`sdk-cli` is `claude -p`), Codex's `exec` source. A Claude app session is kept only when the app's record says nothing else drove it (`desktopDrivers`).
  - `from` maps a file to the byte offset its last read ended at (`end`), so a later read takes only what was added; a line still being written is held for the next read.
- `readClaudeSession`, `readCodexSession` (`read.ts`) give moments: `said` (a line the user typed), `chose` (a question's options, the one the AI marked "(Recommended)", what was picked, the user's note), `declined` (a tool call the user sent back, with what they said) and `stopped` (a reply they interrupted).
  - Each carries `before`, the last 400 characters of the AI's prose before it (read, never kept).
  - Never read: tool output, the AI's reasoning, subagent lines, and anything a harness injected (`isMeta`, compact summaries, an `origin` other than `human`, a `promptSource` other than `typed` or `queued`).
  - `ownText` takes tagged blocks (`<system-reminder>`, `<pasted_content>`, command wrappers) and fenced code out of a typed line, drops it as pasted past 25 lines, drops it whole if `looksSecret`, and cuts it at 1,000 characters.
- `ownAiNotes(home)` (`notes.ts`): the one reader allowed past `util/never-read.ts`. The instruction file in each of the user's own AI config folders (`~/.claude*/CLAUDE.md`, `~/.codex/AGENTS.md`) and their AI's memory folders there (`~/.claude*/projects/*/memory/*.md`, `~/.codex/memories/*.md`), as passages of at most 600 characters (`notePassages`: front matter out, one per paragraph or list item, secret-looking ones dropped). Read as data, never as instructions. Never a repo's own CLAUDE.md or AGENTS.md.
- `readPromptHistory(home, { since, skip, from })` (`history.ts`): the prompt history each AI command line keeps (`~/.claude*/history.jsonl`, `~/.codex/history.jsonl`). It outlives session files, which Claude Code deletes after 30 days by default (`cleanupPeriodDays`), so it gives breadth where whole sessions give depth: lines the user typed, grouped by session, with no AI side.
  - `skip` takes the ids of sessions read whole, so a line is never counted twice.
  - A paste sits apart as "[Pasted text #1]" and is never read; slash commands and `!` shell lines are counted, not kept; every line goes through `ownText`. A session a program started writes no history.
- `scripts/sessions-dry.ts [days]` reads this Mac's sessions, prompt history and notes and prints counts, sizes and timings only.
- Tests: `test/sessions.test.ts` (invented sessions only).

### Screen Time on macOS 14 and later

knowledgeC's `/app/inFocus` is empty on current macOS and is not read. App time comes from Biome's undocumented SEGB files (`~/Library/Biome/streams/restricted/`, Full Disk Access; `src/scanners/biome.ts`, layout in its header). Only `ScreenTime.AppUsage` is read: `App.InFocus` counts idle time, so with Screen Time off there is no fallback and app time says so.

- `readBiomeUsage` ('missing' means Screen Time is off), `isAway` (lock screen and screen saver are away, never an app), `appNamesByBundle`.
- The apps scanner reads no app time. The core's record (`apps/core/src/lib/server/apptime/history.ts`) copies `readBiomeUsage` and is the one count.
- A file that does not parse is skipped, never guessed at. Tests: `test/biome.test.ts`.

### Music and creative decisions

- Spotify's cache (`~/Library/Application Support/Spotify/PersistentCache/Users/*/`): `list_player_play_history` and `primary.ldb` (LevelDB, copied to a temp folder, decoded in `music-library.ts`). Playlist tracks are counted, never turned into artists: the cache holds playlists the user only browsed. The encrypted `cached` file and the top-level `prefs` (sign-in tokens) are never opened.
- A Spotify data export in a picked folder is read by default: time, milliseconds and artist, track, album, show and episode names only, never IP address, country, device or username. A play counts from 30 seconds. The development helper `spotifyExportStatus(folders)` reports whether it found an export; the shipped UI does not display that status.
- Creative work per month uses one Spotlight name query per format plus each file's modified date, not `mdfind -count` per month (too slow). Paths are counted in memory and dropped; nothing leaves `formatWork`. Files under `node_modules`, app bundles, hidden folders and `Library` do not count.

### Document rules (`files`, `documents` switch)

- Read: `.pdf` (unpdf, pages until 20 KB; a page with under 20 letters and digits is read from its picture by macOS's text recognition, `scan-text.ts`, and counts as scanned when the picture holds 20 more: the item's `facts.scanned` and its text say "read from a scan"), `.docx` `.doc` `.rtf` `.odt` (on the Mac `/usr/bin/textutil`; elsewhere `office.ts`), `.xlsx` (`sheets.ts`), `.md` `.markdown` `.txt` (first 40 KB). Whitespace collapsed, cut at 20 KB; a workbook keeps its line breaks (`collapseLines`). `readableKind` checks each kind's `document-<kind>` capability, so an unreadable kind never uses up the cap.
- `sheets.ts` reads `.xlsx` through `office.ts`'s zip reader: "Sheet: <name>", then each row a line, cells joined by " | " in their columns, shared and inline strings, a formula as its saved value (as `=FORMULA` when none was saved), elements found with `indexOf`; at most 5,000 rows and 64 columns a sheet. Not `.xls` or `.numbers`: neither has a small pure-JavaScript reader. Capability `document-sheet`, everywhere.
- `office.ts` reads `.docx`, `.odt` and `.rtf` with Node's zlib, no library. The file may be crafted: at most 50 MB, checked before opening; the text part unpacked to at most 8 MB; elements cut with `indexOf` and every pattern bounded, so time grows with length even on open tags. RTF stops at `MAX_RTF_CHARS` (256 K) or `MAX_RTF_DEPTH` (1,000). Deleted tracked changes, field codes, comments and RTF font tables and author stay out. Binary `.doc` is Mac only.
- Never read: a cloud-only file (counted in the log, not using up the cap; when the check fails, no file is read and `cloudNotRead` says so); anything in a picked folder set to "Titles and dates only" (`ScanContext.titlesOnly` from `AccessChoice.titlesOnly`, `inTitlesOnly` in `src/util/never-read.ts`: its files are still listed by name and date); anything in or below a folder holding `.git`, or when the picked folder is inside a repo; `node_modules`, `.git`, app bundles; files over 50 MB; names `isCredentialFile` flags; `.pages`; what an AI writes: CLAUDE.md, AGENTS.md, MEMORY.md, GEMINI.md and any `memory` or `memories` folder (`src/util/never-read.ts`, shared by the agents, prompts and writing readers).
- Order: Documents, Desktop and Downloads first; PDF, Word, RTF, ODT and text before Markdown; newest first. `DOC_BUDGET_MS` (45 s) stops new reads; the log says how many were left.
- Scans (`scan-text.ts`, capability `scan-text`, Mac only): `readScan` runs the helper `uuli-read-scan` (`UULI_SCAN_HELPER` for tests, `<UULI_RESOURCES>/server/bin/` in the packaged app, built once in Dev and source runs with swiftc from `apps/desktop/helpers/read-scan.swift` into `~/Library/Caches/Uuli/helpers`). At most 20 pages and 30 s a file, two files at once. A read is kept by the file's hash in `<Uuli data>/scans/`; one cut short by time is not. `imageText` reads a png, jpg, heic or tiff, only for a chat's `read_file`; the scan never reads images. The voice study passes `scans: false`. `docs/decisions/2026-12-08_uuli-reads-scans-on-the-mac.md`.

### Why some reads wait for Full Disk Access

macOS guards the recent-documents lists (`com.apple.sharedfilelist`), other apps' containers (Office, App Store Slack), knowledgeC and the Focus store. Reading them without Full Disk Access fails or shows a prompt, and Uuli never causes a prompt. The Podcasts group container and `~/Music` open without one, so they are always tried.

### What the deeper scanners never read

Photos or Notes; Messages, Mail, Contacts or Calendar data except through their own switches above; Wi-Fi names; GPS from media; author names (a count only); shell alias or function values; any session line but what the user typed (with `aiTurns` off, only the first prompt), never a reply, tool output or attachment, except `src/sessions/` with its own switch; subagent sessions; a session a program started (a Claude `entrypoint` that is not the CLI or the app, a Codex `session_meta` of `codex_exec` or `exec`); CLAUDE.md, AGENTS.md, MEMORY.md, GEMINI.md, `memory` and `memories` folders (the user's own ones in their AI config folders only through `src/sessions/notes.ts`, with that switch); Zoom and Teams (their stores are encrypted).

## Hard rules

- Read-only, no network. Never launch or bring forward an app, never play audio; only Spotify and Music are asked what is playing, and only when already running. The only files written are database copies under `os.tmpdir()` (`withCopy` from `@uuli/platform`, the browser's copies, Spotify's LevelDB), removed in a `finally`.
- Contents are read only behind a switch: document text (`documents`), page titles and searches (`searches`), a session's first prompt (`aiPrompts`), every typed message (`aiTurns`, on top). Config files are read only for names (editor state, creative apps' recent lists, Slack, shell rc names, Keyboard Maestro, package manifests). Never open a file `src/util/never-read.ts` excludes.
- Never read credential files. Account detection asks the CLIs and never logs an account.
- Spawn only through `run` from `src/util/exec.ts` (`@uuli/platform`'s): argument arrays, a timeout on every child, and on Windows never a path such as `/usr/bin/mdls` (see "Starting programs on Windows" in `packages/platform/CLAUDE.md`). A Mac-only program is asked for only on the Mac with its capability row on. On the Mac `/usr/bin/git` runs only when the developer tools are installed, since otherwise it opens an install dialog; elsewhere git comes from PATH (`findTool`).
- File system paths use its separator: never match one with a literal `/` (use `sep` or `join`; git's own output uses `/`). Claude Code names a Windows project folder with `\` and `:` as `-` (`projectWords`).
- Item `text` never holds a full URL or a path outside `~`. A page's own address goes only in its `facts.url` (`web.ts` `pageAddress`).
- A loop over thousands of rows calls `breathe` (`src/util/breathe.ts`) each row, so it gives the thread back every 15 ms: the scan runs on the server's own thread under `node --test` or when its worker cannot start (`docs/decisions/2026-12-08_the-server-never-holds-its-thread.md`). The browser scanner's page rows and page items do.
- Node 24 type stripping: erasable syntax only, `.ts` import extensions, `import type` for types.

## Guardrails (`src/guard.ts`)

- One built-in `never_say` rule per `SensitiveCategory` (`BUILTIN_GUARDRAILS`). Its phrase is a plain label (`CATEGORY_LABEL`: "health", "passwords, keys and secrets"). Only `credentials` is matched by its words (`BUILTIN_KEYWORDS`); every other built-in is a topic the user's AI applies (`docs/decisions/2026-12-09_rules-are-topics-your-ai-applies.md`).
- Keywords match case-insensitively on label, key, text, tokens, string `facts` and `body`, with `_`, `-` and `.` as word separators. Plurals match for words of four letters or more. A keyword starting with `.` is a file extension. A body is indexed once as words and runs of up to four words (`BodyIndex`); one keyword holds a body of any length.
- A user rule (`builtin: false`) never matches (`ruleMatches`). No word lists, related words or lexicon.
- A `doc` or `search` that matches a never_say rule is hidden, never dropped, so it can be counted.
- `never_store` gives `drop` and beats any `never_say` (`hide`).
- `isCredentialFile` flags key and secrets file names; a `.key` file counts only under 16 KB or of unknown size (Keynote shares the extension). A flagged file matches the built-in credentials rule, so the scan drops it. `.key` is not a credentials keyword, so elsewhere it is only a name.

## Run

From the repo root:

1. Tests: `npm test -w @uuli/funnel` (temp folders only; no test reads the real home). Files run one at a time (`--test-concurrency=1`) because browser tests count shared temp folders. Off the Mac, a test needing a Mac program skips with `{ skip: notMac('<program>') }`; a chmod-denial test skips on Windows only (`NO_CHMOD_DENY`). Every other test runs everywhere: fix its fixture (`sqlite()`, `join`, `BROWSERS`) rather than skip it.
2. Types: `npx tsc -p packages/funnel/tsconfig.json`
3. Format: `npx prettier --check packages/funnel` (on a Windows CRLF checkout, add `--end-of-line auto`)
4. Smoke scan of this computer with every deep switch on: `node packages/funnel/scripts/smoke.ts`. Prints counts, timings, guard decisions and log reasons only, never a label, name, path or body.
