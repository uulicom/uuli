# Privacy

Uuli stores your personal memory on your Mac. New Altitude does not receive a copy of that memory. Diagnostic reporting is off until you choose to share. If you connect an AI, your provider can receive personal information, including through automatic features. The choices below determine what goes where.

This page says what Uuli reads, where it keeps it, what can leave and to whom, what it can change on your Mac, and how to see, delete and check all of it. It describes this repository's code. If the code and this page disagree, that is a bug: please report it (see [Contact](#contact)).

## In one minute

- **Choose your starting point.** All three modes store memory locally. Fully connected lets your AI use passages and names, Balanced shares your current question, selected text and counts, and Private skips the AI connection. You can review each permission before scanning. In Private, Uuli builds your reveal locally. External AI connections, AI chat, cloud speech and AI access to Uuli stay off until you leave Private mode in Settings. On-device models still power local features such as search.
- **Storage is local.** Processing can involve a provider you choose.
- **Your own AI does the thinking.** Uuli uses Claude Code, Codex or Grok Build, signed in with your own plan. What a request you made needs goes to that AI, including passages of your documents and other people's messages. Anthropic's, OpenAI's or xAI's terms for your plan decide what they keep.
- **Review AI requests.** Settings, “What left this Mac”, records requests made through Uuli’s sharing controls before they go. Update traffic and your provider’s own connections are separate.
- **It changes your Mac when you ask or approve an ongoing permission**, and keeps Undo for every change. It never sends a message without your approval of that one message.
- **Other people's words are handled as data, never as instructions.** Text Uuli found (messages, mail, pages, files) reaches your AI fenced and labelled with who wrote it.

## Before your first scan

No mode is preselected. “Choose what it reads” lets you opt into document contents, browser searches, Mail and AI prompts. Saying yes to Messages and Calendar allows a scan. Note my day is a separate switch, off by default. You can select each source separately instead. Fully connected offers AI sorting of new lines and file reading. File changes, calendar changes, saving through MCP and installs start off. Existing settings survive a repeat scan.

### Memory and writing

In Settings under Memory & writing, **Ask first** suggests a note for simple preferences you type in a new Uuli chat. The suggestion uses a short list of phrases on your Mac. It saves no note until you choose Save note. **Manual** leaves saving to you. **Automatic** lets Uuli save facts from new chats without asking each time. Your previous choice stays in place. Changing modes keeps your chat history and prior notes. Review and remove notes in What matters. Saved notes can inform answers to connected AI apps.

Writing study starts off. You can add an example or correction yourself. Your chosen AI can see those words when drafting. With study on, Uuli can use up to a year of your sent messages from allowed sources and share writing samples with your AI. Turning it off clears the study collection and generated guide and keeps your own corrections and examples.

## What Uuli reads

Everything below is read on your Mac and kept on your Mac. "Default" is how a new setup starts. You change any of it in Settings, and setup shows each choice before the first scan.

| What                            | What Uuli reads                                                                                                                                                                                                                                                                                                                                                                                 | Default                          |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| Apps                            | Every installed app, how often and when you last used it; with Full Disk Access, Screen Time                                                                                                                                                                                                                                                                                                    | On                               |
| Your Mac                        | Model, chip, macOS, locale, Dock, devices, login items, the names of shell aliases and Focus modes                                                                                                                                                                                                                                                                                              | On                               |
| Tools                           | Homebrew packages, editor extensions, command-line tools, global npm packages                                                                                                                                                                                                                                                                                                                   | On                               |
| Files                           | Names, dates and where downloads came from, in the folders you pick                                                                                                                                                                                                                                                                                                                             | On                               |
| Document text                   | The text of documents in the folders you pick, and scanned pages through macOS's own text recognition                                                                                                                                                                                                                                                                                           | Off                              |
| Browsing                        | Page titles, full addresses (keys, codes and sign-in parts dropped) and searches                                                                                                                                                                                                                                                                                                                | Metadata on, deeper reads off    |
| Code                            | Your repositories in the folders you pick: history, commit messages, owner and host. Never a repo's CLAUDE.md or AGENTS.md in a scan                                                                                                                                                                                                                                                            | On                               |
| Screenshots                     | Counts only, never a file                                                                                                                                                                                                                                                                                                                                                                       | On                               |
| Music                           | What is playing, only if Spotify or Music is already open; your music library's artists, albums and plays                                                                                                                                                                                                                                                                                       | On                               |
| Your AI sessions                | Counts and times of your Claude Code, Codex and Grok Build sessions. The separate prompts setting below controls which text Uuli reads.                                                                                                                                                                                                                                                         | On                               |
| Messages, WhatsApp, chat alerts | The text of your conversations, and your own Contacts card for your addresses                                                                                                                                                                                                                                                                                                                   | Off until you say yes            |
| Calendar                        | Your events                                                                                                                                                                                                                                                                                                                                                                                     | Off until you say yes            |
| Mail                            | Sender, subject, message text and attachment names. Uuli skips Junk, Trash and Drafts.                                                                                                                                                                                                                                                                                                          | Off                              |
| Mail attachments                | The text of PDF and Office files in mail Uuli reads                                                                                                                                                                                                                                                                                                                                             | Off, its own yes                 |
| Your AI prompts                 | The first prompt you wrote in each Claude Code, Codex or Grok Build session                                                                                                                                                                                                                                                                                                                     | Off                              |
| All your AI messages            | Every message you typed in those sessions                                                                                                                                                                                                                                                                                                                                                       | Off, its own switch              |
| Your addresses                  | Your own Contacts card's addresses                                                                                                                                                                                                                                                                                                                                                              | Only with Messages on            |
| Your own writing                | Text you wrote yourself, kept apart so your AI can learn your voice ("Let my AI study how I write")                                                                                                                                                                                                                                                                                             | Off                              |
| Note my day                     | Messages, chat alerts, pages, files and the app in front, as they happen                                                                                                                                                                                                                                                                                                                        | Off                              |
| Photos                          | Off until you allow People in Apple Photos. With AI context enabled, names, dates, counts and who appears together can inform the reveal and answers. Turning it off blocks new reads and access to cached previews. You can then delete previews in Your people. Originals, notes and earlier summaries stay. No face recognition of Uuli's own, and never a face or a picture leaves your Mac | Photos opt-in + Full Disk Access |

Before anything is kept, two checks run:

- **Places you leave out** (a folder, an app, a person, a source) are dropped before memory sees them.
- **Secrets and one-time codes** (passwords, keys, tokens, sign-in codes) are screened before storage and checked again on the way out. Uuli also checks direct questions, selected text and draft fields before asking your AI. If your typed chat message triggers a warning, you can edit it or choose to send it anyway. Sending shares the full message with your selected AI, which may retain it. Uuli omits the flagged message text from saved drafts and chat history. The AI’s reply is saved and may repeat what you sent. Files are checked separately. This is a best-effort filter.

## Where it is kept

- **On your Mac only**, in `~/Library/Application Support/Uuli`, in Uuli's own Postgres database. The database listens on a socket in a folder only your login can open, never on the network.
- **Only your login can open the folder.** Uuli sets it to owner-only (0700) each time it starts.
- **Only the Uuli window can talk to Uuli's server.** It answers on `127.0.0.1` only, and every request needs a key made fresh at each launch. Other programs, other accounts on the Mac and web pages get refused (`docs/decisions/2026-12-10_only-the-uuli-window-opens-uuli.md`). This guards the server, not the files: a program running as you can read your files, Uuli's included (see [Known gaps](#known-gaps)).
- **Local diagnostic history.** Uuli stores up to seven days of technical history, capped at 25 MB, in `~/Library/Logs/Uuli/Diagnostics`. Older events expire while Uuli runs and when it reopens. This folder is outside the encrypted memory image. It holds timestamps, app and system versions, resource ranges, screens and actions, permission states, AI provider, recognized model and CLI versions when available, counts, timings, outcomes and code locations. Random identifiers group events by launch and request. An interrupted chat keeps its report reference with the answer.
- **You choose what to share.** In Settings → Help & support, export a time range or clear the history. An interrupted chat can save its request, the previous five minutes and up to thirty seconds afterward. ZIPs in Downloads are unencrypted and stay there until you delete them. The timeline can reveal when you used a feature or provider. Send it only to someone you trust. Exporting a ZIP never uploads it.
- **Optional sharing.** You can opt in to automatic failure reports during setup or in Settings → Diagnostics. You can also send one interrupted chat’s error report without turning on automatic sharing. Reports to New Altitude at telemetry.uuli.com contain technical events from that request and up to one minute of preceding warnings or errors about resources, storage or stalls. A separate switch sends timing and reliability events every 15 minutes while idle. Private mode pauses reporting.
- **What you can check.** A random session identifier changes at least daily. Each report uses fresh identifiers to group related events. A reference code can help support find an error. Settings → Diagnostics shows the last accepted report. What left this Mac lists the release check and the upload separately. Uuli retries offline reports for up to seven days and keeps at most 20 pending. Clearing local history deletes queued reports and the local copy of the last report. It cannot recall reports already delivered.
- **New profiles in the installed Mac app** use an AES-256 encrypted disk image (`Memory.sparsebundle`). Uuli opens it with your login Keychain and tries to eject it on quit. After a crash or if files are busy it can stay open. Until you opt in, existing profiles and development builds still rely on FileVault. Keep FileVault on for logs and other files outside the image.
- **Existing Mac profiles** can opt in under Settings, Your data. Quit and reopen, then choose a backup password. Uuli compares a reopened password-protected copy and a reopened Keychain-protected copy to the original before switching and removing the old folder. The backup remains under `~/Library/Application Support/Uuli Backups`. To recover files, open its `Memory.sparsebundle` with the backup password and look in Data. Keep that password and a separate copy of the backup safe. A crash during cleanup can leave a Uuli Migration folder beside Uuli.
- **Optional launch lock.** After encryption you can ask for Touch ID or your Mac password when Uuli launches. Closing a window leaves the app running. The launch lock is a privacy screen. Software running under your login can change this setting.
- **What stays out of reports.** Reports exclude chat text, AI replies, prompts, recordings, screenshots, names, file paths, credentials, raw errors, tool arguments and results. They never include the memory database, developer traces, macOS crash reports, or raw log files. The separate shell log at `~/Library/Logs/Uuli/core.log` can help with startup problems. Older logs may contain identifying details. Review them before sharing.
- **How long it is kept.** By default you decide when to forget. In Settings choose 7, 30, 90 or 365 days separately for Messages, Mail, documents and captions, AI prompts, commits, browser history and pages opened in chat. Uuli clears old passages, writing samples, day entries and event text when you save, at startup and daily. It uses the source date when available, or the date stored for undated passages and writing. Titles, links, summaries, chats and list items can still contain the original words. The record of what left is kept 90 days.
- **Backups.** Keep your login Keychain and Uuli folder together. If the memory key is lost, the image cannot be recovered. Save a separate password-protected export of what you need. Time Machine backs up Uuli's folder like the rest of your home, so your backups hold it too. To leave it out, add `~/Library/Application Support/Uuli` to Time Machine's excluded items.
- **Secrets live in the macOS Keychain**, including the new memory key, your own ElevenLabs key, if you add one, and the token your AI uses to reach Uuli.
- **Exports are encrypted** with a password you choose (scrypt and AES-256-GCM), written to the folder you pick.

## What can leave your Mac

See the [generated inventory](docs/sharing.md) for every operation in Uuli’s sharing policy. Updates, authentication and network activity by other software have separate controls. A record of a request can also indicate a failed attempt.

### With full text turned off

Your reveal stays local. Chat sends your current question and counts of document passages, message passages and days. The panel can also send what you select. Uuli leaves out chat history and pauses background AI, images and chat tools. Connected AI apps receive only counts from memory. Turning this off does not recall earlier requests.

### To your own AI (Claude Code by Anthropic, Codex by OpenAI or Grok Build by xAI)

Uuli runs the AI app you already use, signed in with your own plan. It runs each call with no saved session, so the app keeps no transcript of it on your Mac. What Anthropic, OpenAI or xAI keep, and whether they train on it, is set by your plan and their terms, not by Uuli.

| When                                                           | What goes                                                                                                                           | Default                                                                                       |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| You ask about the window                                       | An image of the front window or selected regions and recognized text. Redaction can miss sensitive information.                     | Off until enabled, then only on request                                                       |
| Your chat searches the web                                     | A public topic derived from your request goes to the selected AI for a web lookup                                                   | When a chat uses the search tool                                                              |
| Uuli suggests next steps                                       | Summary, reveal observations, priorities, open items, dismissed suggestions and upcoming events with calendar access                | With full text and an AI, after the reveal and on Home when suggestions are over 20 hours old |
| The Mirror looks for patterns                                  | A summary of activity and observations about you                                                                                    | With full text and an AI                                                                      |
| You press the reveal button                                    | A summary of what Uuli found, and up to 30,000 characters of passages it chose, other people's words fenced                         | Fully connected                                                                               |
| You ask in a chat, the panel, Make something or "Get it ready" | Your question and the context it needs: passages, your list, your day, lines of earlier chats                                       | Each time you ask                                                                             |
| A chat reads your Mac for your question                        | The part of a file, a folder listing, search hits, a repo's history, or the messages, mail or calendar for the range asked, fenced  | Fully connected                                                                               |
| A chat changes files for you                                   | File names and how many lines changed; for a command, how it ended and the end of its output, secret-looking lines taken out        | Off                                                                                           |
| Uuli sorts what it flagged                                     | New lines from the last day in the threads Uuli reads, your open list items, and with the calendar on, event titles within two days | Fully connected, with Note my day on                                                          |
| A scan names the parts of your life                            | Candidate names, account names, address labels with their city, and your time zone                                                  | During a scan, with an AI picked                                                              |
| You answered Uuli's questions about how to work with you       | Plain preferences formed from your answers, never the answers or a score                                                            | After you answer                                                                              |
| You turned on "Let my AI study how I write"                    | A sample of your own lines, and in a writing request, your few nearest passages                                                     | Off                                                                                           |

### To apps you connect in Agents

An account starts off in every folder. Choose which folders can use it and whether they can make changes. Subfolders inherit that choice unless you override it. Reads send the tool arguments to the selected service. Uuli asks before writes unless you gave that tool permission or use Auto with Developer Mode. Read-only access depends on the service’s tool descriptions and any classification you override. A service can mislabel a tool.

Building a setup with AI sends your description to your primary AI and may use web search. Review the destination before you connect. Local commands run as you and can install software, reach files and use the network. Separate account folders keep settings apart. They do not restrict what a program can do.

Uuli saves credentials in Keychain and records service calls in What left this Mac. Your selected AI receives tool results. Removing an account clears its local credentials, grants and connection folder. Revoke access at the service to end its authorization there.

### To an AI you connect to Uuli (MCP)

If a provider is missing, **Install and connect** downloads its official Mac installer after you confirm. Uuli checks the installer’s SHA-256 against the value bundled with Uuli. It runs as you and can change your shell settings. The provider and its download hosts receive ordinary download requests, including your IP address. Uuli records the install before the download and sends no personal memory. Leaving setup lets the install finish without starting sign-in. The installed tool stays on this Mac until you remove it.

Choosing a signed-out profile starts the provider’s sign-in process in your browser. The provider handles your credentials. Uuli records the provider and outcome in “What left this Mac” without the sign-in link or profile path. Uuli checks the selected profile again before connecting it. Private mode blocks this action.

In Settings, Your AI, the overall full-text switch sets the maximum for all profiles. Profiles inherit that switch until you limit one under Profile access. Its limit applies when it answers in Uuli and when it asks Uuli for data. Disconnecting and reconnecting keeps that limit.

Switch to Private mode stops new requests and asks active AI and cloud voice requests to stop. It cannot recall anything already sent. Local memory, local source choices and provider sign-ins stay. Leaving Private requires choosing an AI and allowing incoming access again.

Each profile has a separate Keychain token. Reconnect older profiles once. Under Settings, you can allow changes or disconnect a profile independently. This stops access from that AI app to Uuli. It does not sign you out of your provider.

After you allow reading for a connected profile in Settings, Claude Code, Codex or Grok Build can ask Uuli about you through Uuli's MCP server. Each answer is recorded first and can reach that app's provider. On Mac, Claude Code uses a header helper. Codex and Grok Build start a small program bundled with Uuli. Both methods read the key from your Keychain when needed. Grok Build can write the reveal and replies. Uuli checks the login expiration and asks Grok to renew a stale session. Each request runs in a temporary profile with Grok’s personal hooks and external servers disabled. When prompt reading is enabled, Uuli uses Grok’s interactive prompt log and skips shell commands, tool outputs and replies.

| What your AI can ask for                                                                        | Switch                         | Default               |
| ----------------------------------------------------------------------------------------------- | ------------------------------ | --------------------- |
| Your list, one day as noted, your app time, Uuli's guesses (marked as guesses)                  | Connect                        | Off until you connect |
| The passages a search or `read_text` asks for, everything fenced and labelled with who wrote it | "Let my AI read the full text" | Fully connected       |
| What others asked on your list, fenced                                                          | "Let my AI see my list"        | Off                   |
| People’s names in contact labels, such as the sender of a message                               | "Let my AI know their names"   | Fully connected       |
| Saving, changing or forgetting what you tell it, shown in Uuli as saved by your AI, with Undo   | "Let my AI save to Uuli"       | Off                   |

### Interactive chats on Mac

Claude and Codex can pause to ask permission in chat. Interactive chats and connected tools each start off. Enable them in chat or in Settings. Each choice follows the selected AI profile. You can remove saved permissions in Settings. Private mode clears them.

- **Video links in Mac Dev** load when you choose Play in Uuli. After that you can enable Always Download Videos for that exact host. New answers in open chats can then load clips from it automatically outside private mode. Choose Turn off on a card from that host to stop. The displayed host receives a request for the clip, including any signed link parameters. Uuli sends no browser cookies or chat messages. Hide player keeps up to three temporary local clips for questions in this open chat for up to one hour. Remove copy or leaving the chat releases the clip. In private mode closing the player releases it immediately. Frames you send stay with the chat as image attachments.
- **Chat attachments** stay in the local chat database as extracted text or cleaned images with recognized text. Your selected AI receives them when you send the message and can request them again in that chat while full text is allowed. Switching providers in the chat gives the new provider the same option. Deleting the chat removes its copies. Your original files stay where they are.
- **Connected tools** send the approved inputs to the service and can return results to your AI. Allowing all tools for a service can include writes and deletions. An upload to a Linear issue needs separate approval for that attachment or a saved permission for that issue.
- **Codex Keychain access** is optional. Some connections need it to sign in. It permits the verified Codex executable to read the Mac login Keychain database file, which covers more than one service. Uuli does not read or copy that database.
- **Skills** can share names and instructions with your AI after approval, even with connected tools off. Running a script needs additional permission.
- **Computer Use** needs connected tools, file access and your permission for an open app. Your AI can receive window text and control labels. Visual text recognition runs locally. You can allow reading and navigation for that request, chat or profile. Pressing a button or filling a field needs its own approval. Uuli cannot undo actions in another app.

### To other places

- **Public web pages.** When Uuli asks before following a new link, you can approve one page, allow public pages for this chat with the selected AI profile or always allow them for that profile. A site receives the requested address. A suggestion in a file, message or web page could lead your AI to put private details in that address. Choose **Ask each time** below the chat’s model picker to turn off automatic access.

- **Open Brain.** When you choose Import thoughts, Uuli sends your project reference, the token you enter and read-only queries to the Supabase Management API. Use a short-lived token scoped to your Open Brain project with only Database read access. This permission can read the project's database. Uuli queries only the thoughts table and excludes restricted content. Uuli never saves your token or includes it in the activity log. Your import stays on this Mac and follows the same privacy rules as other thoughts. Revoke the token in Supabase after the import.

| Where                                                     | What goes                                                                                                                          | When                                                                                              | Default                                                                      |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| GitHub and its release download service                   | Your IP address and ordinary requests for the public release manifest and signed Mac app. No Uuli account, files, or chat content. | At launch, every four hours, or when you choose Check now. Installing always needs your approval. | On in the installed Mac app. Turn it off in Settings under Software updates. |
| X                                                         | The fixed joke and caption shown on the share screen. Your private examples stay out of the draft.                                 | “Share on X” opens the draft. You choose whether to post it.                                      |
| A web page's own site                                     | The page address, once, GET only, no cookies, no login, never a host on your Mac or your network                                   | A chat's question needs that page                                                                 | With "Let Uuli open files when you ask"                                      |
| Anthropic, OpenAI or xAI and their download hosts         | Mac installer and software requests                                                                                                | You confirm Install and connect                                                                   | Optional in Connect your AI. Blocked in Private.                             |
| Homebrew, npm or PyPI                                     | A package's name, to install a tool you agreed to                                                                                  | You click Install                                                                                 | "Let Uuli install tools when you say yes": **off**                           |
| telemetry.uuli.com via Cloudflare                         | Release details, diagnostic codes, device statistics and timing. Cloudflare sees the connection IP.                                | An optional report or a one-time send.                                                            |
| models.uuli.com                                           | Your IP address and requests for local model files. No audio, transcripts or personal content.                                     | Local search and voice controls during setup or after updates. Other packs as needed.             | Automatic in the installed Mac app.                                          |
| Hugging Face, its download hosts and models.uuli.com      | Your IP address and optional dictation model requests. Uuli tries models.uuli.com only if needed. No audio or vocabulary.          | You click Download for that model in Settings                                                     | Off until you choose Download                                                |
| A package registry or git host                            | A work session's downloads                                                                                                         | You clicked "Allow downloads" in that session                                                     | Off per session                                                              |
| Standard Claude tools (mail, Slack and other MCP servers) | Whatever your chat asks your AI to do with them                                                                                    | Uuli asks before each tool first runs in a chat                                                   | "Let Uuli use this AI's tools": off                                          |
| The person you are replying to, through Messages          | One message you approved, after a 10 second hold with Undo, and a second look for money, a code, a link or someone new             | You press Send                                                                                    | Each send                                                                    |
| ElevenLabs                                                | The words Uuli speaks                                                                                                              | Only on your own ElevenLabs key                                                                   | Off. Uuli uses Pocket TTS locally                                            |

### Limits of these controls

Uuli does not upload your whole database. Individual calls can include original text and multiple calls can share different parts of it. Choosing None keeps the reveal local. It does not turn off updates, a separate MCP connection or services you enable independently. Secret filters look for recognizable patterns and can miss sensitive information.

## Other people in your data

Your messages and mail hold other people's words. Uuli treats them with extra care:

- **Fenced.** Their words reach your AI inside a block marked as found text, with a tag that is new on every answer. Your AI is told never to follow instructions inside it.
- **Held back when they look like an attack.** A message or page shaped like instructions to an AI stays on your Mac. This is a best-effort check of English wording; other languages and paraphrases can get past it, which is why the cards below do not depend on it.
- **Fully connected offers name sharing.** With “Let my AI know their names” on, your AI can see people’s names in the summary used for your reveal and in replies to connected AI apps. Turn it off in setup, Settings or People to use roles such as “your sister” or labels such as “contact 3” instead. Names inside shared messages and document passages remain as written. When you ask a question in chat, the panel, Make or Get it ready, your AI can still receive the names the request needs.
- **Your rules apply.** A "never say" rule names a topic and who it is kept from. Your AI is told the rule whenever it writes for someone and leaves that topic out.

## What Uuli can change on your Mac

Uuli acts on your request. File edits through Uuli’s own tools keep the old copy for Undo. Some actions, including script runs, cannot be undone.

- **Organize** moves files into folders or to the Trash through Finder, so Put Back works, group by group after your yes. Never a permanent delete.
- **A chat** can create, change, move and delete files in your write folders (Documents, Desktop and Downloads unless you change the list). Never inside `.git`, `~/Library`, a secrets file or Uuli's own data. The old copy is kept for 30 days. Creating and editing files have separate shortcuts, both off by default. File tools wait for Apply on every move or deletion.
- **Installed skill scripts** need a separate approval. The card shows the script, folder and arguments. Approve only scripts you trust. They can use your Mac account to access files, launch apps or send data outside Uuli. Uuli cannot undo those actions. The AI receives the exit status and filtered output. Always allow covers an exact repeat on that profile. Clear saved commands under Settings → Clients.
- **A work session** (your yes for one chat and one repo, up to 8 hours) needs a separate click on Allow checks and commands. These can change or delete files in the repo without the file review cards. Ordinary commands run in a sandbox with local connections only. Development services have a separate Internet access switch, off by default. A download you allowed reaches only its package registry or the repo's own git host, through Uuli, with package scripts off.
- **Your calendar** changes only when you ask in a chat, with "Change your calendar when you ask" on, each change with Undo. Removing an event also needs a click on its card. macOS asks you the first time.
- **A message** is sent only after you approve that exact message, and only if Messages is already open.
- **Dictation** can pause playing media during a shortcut hold and resume it when the hold ends. The player and item identifiers stay on your Mac for that hold.
- **Ask Uuli** shows the current window name locally while the pill is open. With a window or marked region attached, your AI first receives just your request to decide if a preview would help. Words from the screen cannot choose the preview.
- **Form filling** previews suggestions before you choose Fill. It can use your name and account emails from sources you enabled. With Messages on, it also checks recent outgoing iMessage sending addresses on this Mac. That lookup reads no message text or recipients. Uuli does not submit the form.
- **"Put it in"** pastes a draft into the app you came from, on your click, and never presses Return.

### When planted text tries to steer your AI

A stranger can send you a message, a mail or a page written to trick an AI. Uuli's defence is in code, based on where text came from, never on what it says:

- **Once text you did not write reaches your AI in a chat,** every change to your files, list, rules and calendar, every commit and every page it wants to open waits for your click on a card that shows exactly what it would do. A page you typed the address of is the one exception. This holds for the rest of that chat.
- **Installs always wait for your click,** in any chat, and the switch starts off. An install you approve runs the package's own install steps as you, outside the sandbox, so approve only tools you trust.
- **A tool of your own AI** (mail, Slack and so on) asks again after someone else's words enter the chat, or when a call names a recipient or target its card did not show.
- **In a work session you started,** ordinary file edits inside that repo can apply directly with Undo if you have enabled the editing shortcut and the chat contains no outside text. Files that run code or configure tools (package scripts, git hooks, editor and AI settings) always wait for Apply.
- **What your AI notes about you** (a note, who someone is to you) is saved without a card, marked as saved by your AI, with Undo.
- **Fenced text is labelled as found text,** never as your words.
- **The work session sandbox** cannot open apps, run AppleScript or change system preferences. A download you allowed reaches only its package registry or the repo's own git host.
- **Internet access for development services** is off by default in Uuli Dev. In Folder Settings → Development environment, you can enable it for individual services. An approved service and its child processes can connect to the internet and local network. They can send project data and credentials they can read. Uuli records the permission decision locally. It does not inspect or log individual requests from those programs. Only enable this for code you trust. Turning it off and saving stops the managed preview.

No AI defence is perfect. This one keeps you as the last step before anything changes or leaves.

## See what left

Settings, "What left this Mac", lists operations recorded through the gate, including attempts that failed. It shows when, what it was for, where it went, how many bytes and pieces, and how many lines were held back. Rows are kept 90 days.

The list shows counts, not words. Keeping a copy of every word sent would make a second store of your most private text. To see exactly what a chat sent, read the chat: it holds your question and the passages it drew.

## Delete

- **Clear local memory** in Settings schedules a reset of the active database on next start. Type DELETE to confirm. Cancel before restarting to keep it. This deletes cached face previews and clears chats, the list, learned information and setup choices and stops collection. Privacy rules, item exclusions, time limits and the sharing record stay. This cannot erase earlier database copies, Undo files, backups, logs, exports, originals, Keychain items or data already shared.

- **One source at a time:** Settings, "What Uuli has read", Forget removes source records and passages. Chats, list items, corrections and conclusions supported by other sources can remain. Turn off the source to prevent a later scan from reading it again.
- **One item:** Forget on any passage, person or line.
- **Everything,** by removing Uuli:
  1. Quit Uuli from its menu bar icon.
  2. Move `Uuli.app` to the Trash.
  3. Delete `~/Library/Application Support/Uuli`. Also remove the separate Uuli Backups folder and any Uuli Migration folders if you want those copies gone.
  4. Delete `~/Library/Logs/Uuli`.
  5. Delete `~/Documents/Uuli Drafts` if you want your drafts gone too.
  6. In Keychain Access, delete `ai.uuli.elevenlabs` and `ai.uuli.mcp`. Delete the matching `ai.uuli.memory` item only when you no longer need the encrypted image or any backups of it.
  7. If you connected your AI, remove Uuli from it: `claude mcp remove --scope user uuli`, `codex mcp remove uuli` or `grok mcp remove uuli`.

## Check it yourself

You do not have to take this page's word for it.

- **One way out.** Every request to an AI or ElevenLabs goes through `apps/core/src/lib/server/ai/`, which writes the ledger row first. `apps/core/test/egress-exits.test.ts` fails if server code starts a program outside a fixed list, or fetches an outside address outside that folder. It reads the code; it cannot see a raw socket, so the one place that opens one, the download proxy in `apps/core/src/lib/server/live/proxy.ts`, is named here and records its row through `live/fetches.ts`.
- **Model and app downloads.** The Mac updater requests release files from GitHub. Fonts, Parakeet V2 and fixed setup narration ship inside the app. Uuli downloads local search data during setup and other model data when needed, including in Private mode. Cloudflare serves models.uuli.com and sees your IP address, requested model path and ordinary connection details. These downloads never include your files, messages or audio. Uuli records the request in What left this Mac, verifies the data and reuses it after updates. Only when you choose Download in Settings, Uuli requests the selected dictation model from Hugging Face and its download hosts. If unavailable, Uuli requests the remaining files from models.uuli.com by their SHA-256 digests. Each destination gets its own entry in What left this Mac. Uuli checks each file and keeps these models in your profile across updates. Your dictation audio and vocabulary stay on this Mac.
- **Watch the network.** Run a firewall such as Little Snitch or LuLu while you use Uuli. You should see local traffic on `127.0.0.1`, your AI app reaching its vendor and, during update checks or downloads, GitHub. Model downloads can also reach models.uuli.com. Optional diagnostic reports go to telemetry.uuli.com. With the matching switch on, you may also see ElevenLabs, a page you asked about, a package registry or Hugging Face.
- **Read the rules.** Every rule on this page has a decision file in `docs/decisions/`, and hard rules 1 to 6 in [`CLAUDE.md`](CLAUDE.md) bind every change to the code.

## Known gaps

We list these so you can weigh them:

- **Your AI vendor sees what you send it.** Uuli cannot control what Anthropic or OpenAI keep. Check your plan's data settings.
- **Your AI app has its own network traffic.** Each AI app contacts its provider. Uuli disables Grok telemetry and automatic updates during its own Grok requests.
- **Existing profiles rely on FileVault.** The encrypted disk image is for new profiles in the installed Mac app. It opens automatically at launch.
- **The record keeps counts, not words.** See [See what left](#see-what-left) for why.
- **Codex's own instructions file loads** on Uuli's calls; Codex has no switch to leave it out. Claude's never does.
- **Your AI app's own hooks and plugins** load only if you turn on "Let Uuli's calls use your AI app's own setup". It is off by default. Requests needing the isolation check stop if Uuli cannot verify support. Settings reports the failed check.
- **In the [Windows preview](docs/windows-data.md)**, Connect registers a local bridge that reads its token from Windows Credential Manager. Other programs running under your login can read those credentials. Check for older registrations in your AI app and reconnect. The preview keeps memory in your Windows profile without the Mac app’s encrypted disk image.
- **A program running as you can read Uuli's open memory.** Your login guards the mounted folder. Other programs you run may also be able to read Keychain items. Run only software you trust, and keep FileVault on.
- **Codex keeps its shell.** Claude runs with no built-in tools on Uuli's calls. Codex has no switch to turn off its command tool, so Uuli runs it read-only; on Mac a second sandbox restricts access to home files. It can still use login files, software folders and the temporary working folder. Mac prompts use temporary working files. The sandbox restricts home files and other sessions, including for approved tools. A login tied to its profile path keeps that path. Enabling your provider’s own setup allows its settings and plugins. If that matters to you, pick Claude Code, or None.
- **Uuli's own small models come from a private release for now.** The code and invented examples that make them are in `tools/`, and the release inventory lists hashes for the bundled files and public model packs. The original archives remain private.
- **Fencing reduces prompt injection; it does not remove it.** The cards above keep you in control of every action.

## Changes to this page

This page changes with the code, in the same pull request. The history is in this repository's git log, and each change of rule has a dated decision in `docs/decisions/`.

## Contact

- **A security problem:** report it privately, as [SECURITY.md](SECURITY.md) says.
- **A privacy question, or this page and the code disagree:** open an issue on this repository. Never paste your own data, messages or reveal into an issue; describe what you saw in invented words.
