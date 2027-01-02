# Privacy

On macOS, Windows and Linux, Uuli stores your memory locally. New Altitude does not receive a copy of your memory database. If you connect an AI, your provider can receive personal information, including through automatic features. Failure and performance reporting are optional. The [daily active count](#where-it-is-kept) has a separate switch that starts on for new Fully connected setups.

This page describes the code on `main`. Your installed version may differ. If the code and this page disagree, please [tell us](#contact).

## In one minute

- **Choose your starting point.** Fully connected lets your AI use relevant passages and names. Asking about a window can also send an image. Balanced shares your question, selected text and counts. Private keeps the summary and search local. It turns off AI chat, AI access to Uuli and cloud speech. You can review the choices before scanning.
- **Check for sensitive information.** Uuli can save passwords, keys and sign-in codes in enabled sources and chats. These can reach your AI. [Review what you include](#passwords-and-sign-in-codes) before scanning or sharing.
- **Check which AI is answering.** Your provider’s terms and account settings determine how it handles requests. A tool, agent or background task may use a different service from the one answering your chat.
- **Review AI requests.** In Settings, open “What left this Mac” on macOS or “What left this computer” on Windows and Linux. It records requests through Uuli’s sharing controls, including failed attempts. Update traffic and your provider’s own connections are separate.
- **Review permissions.** Some approvals cover later actions. Uuli can undo many file changes, but it cannot undo every action by a script, connected tool or external service.
- **Other people's words are handled as data, never as instructions.** Text Uuli found (messages, mail, pages, files) reaches your AI fenced and labelled with who wrote it.

## Before your first scan

Choose a mode, then review the proposed sources, folders and tools. Select **Customize what Uuli touches** to change them before **Get Started**. Existing profiles keep their saved choices.

On a new **Fully connected** setup, supported sources can include document contents, browser searches, all your prompts in supported AI sessions, messages, calendar and mail. With full text enabled, your AI can use names and passages, open and edit files, request connected tools and change supported calendars. Operating system permissions and action approvals still apply. Mail attachment text, software installs and saving through MCP require separate choices. **Note my day** has its own switch.

### Memory and writing

In Settings under Memory & writing, **Ask first** suggests a note for simple preferences you type in a new Uuli chat. The suggestion uses a short list of phrases on your computer. It saves no note until you choose Save note. **Manual** leaves saving to you. **Automatic** lets Uuli save facts from new chats without asking each time. Your previous choice stays in place. Changing modes keeps your chat history and prior notes. Review and remove notes in What matters. Saved notes can inform answers to connected AI apps.

Writing study starts off. You can add an example or correction yourself. Your chosen AI can see those words when drafting. With study on, Uuli can use up to a year of your sent messages from allowed sources and share writing samples with your AI. Turning it off clears the study collection and generated guide and keeps your own corrections and examples.

## What Uuli reads

The table shows initial scan choices for supported sources. “Fully connected” in the last column means the option starts on only in that mode. You can change sources in Settings. See [Windows data and connected apps](docs/windows-data.md) and [Linux desktop access](docs/linux-preview.md#what-the-desktop-can-report) for platform details.

| What                     | What Uuli reads                                                                                                                                                                                                                                                                                                                                        | Default                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------- |
| Apps                     | Installed apps and available usage history, including Screen Time on Mac with Full Disk Access                                                                                                                                                                                                                                                         | On                                            |
| Your computer            | Hardware, operating system and locale. On Mac, this can include Dock items, devices, login items, shell alias names and Focus modes.                                                                                                                                                                                                                   | On                                            |
| Tools                    | Installed development tools, editor extensions and package names where available                                                                                                                                                                                                                                                                       | On                                            |
| Files                    | Names and dates in selected folders. Download origins where available. Redirected Windows folders start unchecked.                                                                                                                                                                                                                                     | On                                            |
| Document text            | Text in selected folders, including text recognized locally in scanned documents                                                                                                                                                                                                                                                                       | Fully connected                               |
| Browsing                 | Visit metadata. Deeper reads include page titles, addresses and searches. Paths and query values may contain private information.                                                                                                                                                                                                                      | Metadata on. Deeper reads in Fully connected. |
| Code                     | Your repositories in the folders you pick: history, commit messages, owner and host. Never a repo's CLAUDE.md or AGENTS.md in a scan                                                                                                                                                                                                                   | On                                            |
| Screenshots              | Counts only, never a file                                                                                                                                                                                                                                                                                                                              | On                                            |
| Music (Mac)              | What is playing, only if Spotify or Music is already open; your music library's artists, albums and plays                                                                                                                                                                                                                                              | On                                            |
| Your AI sessions         | Counts and times of your Claude Code, Codex and Grok Build sessions. The separate prompts setting below controls which text a scan reads. A chat can open a whole session when you ask.                                                                                                                                                                | On                                            |
| Messages and chat alerts | On Mac, Messages, WhatsApp and chat alerts. On Windows, saved chat notification previews. Unavailable on Linux.                                                                                                                                                                                                                                        | Fully connected                               |
| Calendar (Mac)           | Your events                                                                                                                                                                                                                                                                                                                                            | Fully connected                               |
| Mail (Mac)               | Sender, subject, message text and attachment names. Uuli skips Junk, Trash and Drafts.                                                                                                                                                                                                                                                                 | Fully connected                               |
| Mail attachments         | The text of PDF and Office files in mail Uuli reads                                                                                                                                                                                                                                                                                                    | Off, its own yes                              |
| Your AI prompts          | Your first prompt in each supported session                                                                                                                                                                                                                                                                                                            | Fully connected                               |
| All your AI messages     | Every prompt you typed in those sessions                                                                                                                                                                                                                                                                                                               | Fully connected                               |
| Your addresses (Mac)     | Your own Contacts card's addresses                                                                                                                                                                                                                                                                                                                     | Only with Messages on                         |
| Your own writing         | Text you wrote yourself, kept apart so your AI can learn your voice ("Let my AI study how I write")                                                                                                                                                                                                                                                    | Off                                           |
| Note my day              | Messages, chat alerts, pages, files and the app in front, as they happen                                                                                                                                                                                                                                                                               | Off                                           |
| Photos (Mac)             | Off until you allow People in Apple Photos. With AI context enabled, names, dates, counts and who appears together can inform the reveal and answers. Turning it off blocks new reads and access to cached previews. You can then delete previews in Your people. Originals, notes and earlier summaries stay. Uuli does not perform face recognition. | Opt-in and Full Disk Access                   |

### Passwords and sign-in codes

Uuli has no general filter for secrets in chat, scans or shared content. A password, API key or one-time code can appear in local memory, chat history, attachments, screenshots or command output. If that content goes to a connected AI or tool, the recipient can receive the secret too. Do not rely on a warning before sending.

- Exclude sensitive folders and sources before scanning. Review selected text, files and visible windows before asking your AI about them.
- For browsing history, Uuli removes embedded usernames and passwords, fragments and common tracking fields from page addresses. Paths and query values can still contain sign-in links or tokens.
- When Uuli supplies credentials to a connected command, it masks exact matches of supplied values at least six characters long in that command’s output. Shorter values, transformed copies and other secrets can remain visible. See [how Uuli handles chat input](docs/decisions/2026-12-21_chat-input-goes-directly.md).

## Where it is kept

| Desktop | Default profile                      | Default logs               | Store for saved credentials |
| ------- | ------------------------------------ | -------------------------- | --------------------------- |
| macOS   | `~/Library/Application Support/Uuli` | `~/Library/Logs/Uuli`      | Login Keychain              |
| Windows | `%APPDATA%\Uuli`                     | `%LOCALAPPDATA%\Uuli\Logs` | Windows Credential Manager  |
| Linux   | `~/.local/share/Uuli`                | `~/.local/state/Uuli`      | Desktop Secret Service      |

Linux uses `XDG_DATA_HOME` and `XDG_STATE_HOME` when set. On Mac, Uuli uses PostgreSQL on a local socket. Windows and Linux use PGlite inside the app. The encrypted disk image and launch lock described below are Mac features.

- **Local access.** The desktop app serves its main interface on `127.0.0.1` and uses a fresh sign-in key at launch. Connected AI profiles and paired phones have separate access controls. Programs running under your login may be able to read your files and saved credentials.
- **Local diagnostic history.** Uuli stores up to seven days of technical history, capped at 25 MB, in the `Diagnostics` folder under the log location above. Older events expire while Uuli runs and when it reopens. This folder is outside the encrypted memory image. It holds timestamps, app and system versions, resource ranges, screens and actions, permission states, AI provider, recognized model and CLI versions when available, counts, timings, outcomes and code locations. Random identifiers group events by launch and request. An interrupted chat keeps its report reference with the answer.
- **You choose what to share.** In Settings → Help & support, export a time range or clear the history. An interrupted chat can save its request, the previous five minutes and up to thirty seconds afterward. ZIPs in Downloads are unencrypted and stay there until you delete them. The timeline can reveal when you used a feature or provider. Send it only to someone you trust. Exporting a ZIP never uploads it.
- **Daily active count.** With this switch on, official releases count an installation at most once per Pacific day, when you click or type in Uuli. Older versions use UTC. Uuli sends the app version, build, platform and a one-time signed proof to New Altitude at telemetry.uuli.com. No device ID or personal content is included. Cloudflare, which hosts the service, sees your IP address in transit. The service uses it for short-lived rate limits and never writes it to the count database. Daily totals and quality flags are deleted after 30 days, apart from Cloudflare’s temporary recovery copies. New installations that choose Fully Connected start with the switch on, shown before you continue. Every other setup choice starts with it off, and existing installations are asked once. Change it anytime in Settings → Diagnostics. Private mode pauses it. The sharing record lists both requests. Dev tests the count locally and sends nothing.
- **Optional sharing.** You can opt in to automatic failure reports during setup or in Settings → Diagnostics. You can also send one interrupted chat’s error report without turning on automatic sharing. Connection errors can include the provider, the step that failed and how long it took. Custom ACP agents share one category. Uuli excludes their names, commands, paths, raw error messages and chat content. Reports to New Altitude at telemetry.uuli.com contain technical events from that request and up to one minute of preceding warnings or errors about resources, storage or stalls. A separate switch sends timing and reliability events every 15 minutes while idle, including whether Reveal generated a story, recovered, fell back to local stats, had AI disabled or failed. It excludes Reveal text. Private mode pauses reporting.
- **What you can check.** A random session identifier changes at least daily. Each report uses fresh identifiers to group related events. A reference code can help support find an error. Settings → Diagnostics shows the last accepted report. The sharing record lists the release check and the upload separately. Uuli retries offline reports for up to seven days and keeps at most 20 pending. Clearing local history deletes queued reports and the local copy of the last report. It cannot recall reports already delivered.
- **New profiles in the installed Mac app** use an AES-256 encrypted disk image (`Memory.sparsebundle`). Uuli opens it with your login Keychain and tries to eject it on quit. After a crash or if files are busy it can stay open. Until you opt in, existing profiles and development builds still rely on FileVault. Keep FileVault on for logs and other files outside the image.
- **Existing Mac profiles** can opt in under Settings, Your data. Quit and reopen, then choose a backup password. Uuli compares a reopened password-protected copy and a reopened Keychain-protected copy to the original before switching and removing the old folder. The backup remains under `~/Library/Application Support/Uuli Backups`. To recover files, open its `Memory.sparsebundle` with the backup password and look in Data. Keep that password and a separate copy of the backup safe. A crash during cleanup can leave a Uuli Migration folder beside Uuli.
- **Optional Mac launch lock.** After encryption you can ask for Touch ID or your Mac password when Uuli launches. Closing a window leaves the app running. The launch lock is a privacy screen. Software running under your login can change this setting.
- **What stays out of reports.** Reports exclude chat text, AI replies, prompts, recordings, screenshots, names, file paths, credentials, raw errors, tool arguments and results. They never include the memory database, developer traces, macOS crash reports, or raw log files. The separate shell log at `~/Library/Logs/Uuli/core.log` can help with startup problems. Older logs may contain identifying details. Review them before sharing.
- **How long it is kept.** By default you decide when to forget. In Settings choose 7, 30, 90 or 365 days separately for Messages, Mail, documents and captions, AI prompts, commits, browser history and pages opened in chat. Uuli clears old passages, writing samples, day entries and event text when you save, at startup and daily. It uses the source date when available, or the date stored for undated passages and writing. Titles, links, summaries, chats and list items can still contain the original words. The record of what left is kept 90 days.
- **Mac backups.** Keep your login Keychain and Uuli folder together. If the memory key is lost, the image cannot be recovered. Save a separate password-protected export of what you need. Time Machine backs up Uuli's folder like the rest of your home, so your backups hold it too. To leave it out, add `~/Library/Application Support/Uuli` to Time Machine's excluded items.
- **Saved credentials.** Uuli uses the system store above for credentials such as connection tokens. This does not protect copies you paste into chat or save in a document.
- **Memory exports are encrypted** with a password you choose (scrypt and AES-256-GCM), written to the folder you pick.

## What can leave your computer

See the [generated inventory](docs/sharing.md) for every operation in Uuli’s sharing policy. Updates, authentication and network activity by other software have separate controls. A record of a request can also indicate a failed attempt.

### With full text turned off

Your reveal stays local. Chat sends your current question and counts of document passages, message passages and days. The panel can also send what you select. Uuli leaves out chat history and pauses background AI, images and chat tools. Connected AI apps receive only counts from memory. Turning this off does not recall earlier requests.

### To your selected AI

Uuli can use a signed-in AI profile, a compatible Agent Client Protocol (ACP) agent or a local model. Options vary by platform. A provider or agent can keep its own session history and contact other services. Check its settings and terms for retention and training. Deleting a chat in Uuli cannot erase copies held by a provider.

A team can use several providers. Each worker can receive its assignment, relevant context and tool results. Review the selected profiles and permissions before starting the team.

| When                                                           | What goes                                                                                                                                                                                                       | Default                                                                                       |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| You ask about the window                                       | An image of the front window, selected regions or the current screen and recognized text. Sensitive information may be visible.                                                                                 | On request. Enabled in new Fully connected setups where supported.                            |
| Your chat searches the web                                     | A public topic derived from your request goes to the selected AI for a web lookup                                                                                                                               | When a chat uses the search tool                                                              |
| Uuli suggests next steps                                       | Summary, reveal observations, priorities, open items, dismissed suggestions and upcoming events with calendar access                                                                                            | With full text and an AI, after the reveal and on Home when suggestions are over 20 hours old |
| The Mirror looks for patterns                                  | A summary of activity and observations about you                                                                                                                                                                | With full text and an AI                                                                      |
| You press the reveal button                                    | A summary of what Uuli found, and up to 30,000 characters of passages it chose, other people's words fenced                                                                                                     | Fully connected                                                                               |
| You ask in a chat, the panel, Make something or "Get it ready" | Your question and the context it needs: passages, your list, your day, lines of earlier chats                                                                                                                   | Each time you ask                                                                             |
| A chat reads your computer for your question                   | The part of a file, a folder listing, search hits, a repo's history, the messages, mail or calendar for the range asked, or your past sessions in other AI apps with their replies, commands and output, fenced | Fully connected                                                                               |
| A chat changes files for you                                   | File names and change counts. For a command, its result and the end of its output, which may include sensitive text.                                                                                            | File edits in Fully connected. Commands have separate permissions.                            |
| Uuli sorts what it flagged                                     | New lines from the last day in the threads Uuli reads, your open list items, and with the calendar on, event titles within two days                                                                             | Fully connected, with Note my day on                                                          |
| A scan names the parts of your life                            | Candidate names, account names, address labels with their city, and your time zone                                                                                                                              | During a scan, with an AI picked                                                              |
| You answered Uuli's questions about how to work with you       | Plain preferences formed from your answers, never the answers or a score                                                                                                                                        | After you answer                                                                              |
| You turned on "Let my AI study how I write"                    | A sample of your own lines, and in a writing request, your few nearest passages                                                                                                                                 | Off                                                                                           |

### To apps you connect in Agents

An account starts off in every folder. Choose which folders can use it and whether they can make changes. Subfolders inherit that choice unless you override it. Reads send the tool arguments to the selected service. Uuli asks before writes unless you gave that tool permission or use Auto with Developer Mode. Read-only access depends on the service’s tool descriptions and any classification you override. A service can mislabel a tool.

Building a setup with AI sends your description to your primary AI and may use web search. Review the destination before you connect. Local commands run as you and can install software, reach files and use the network. Separate account folders keep settings apart. They do not restrict what a program can do.

Uuli saves credentials in the system credential store and records service calls in the sharing record. Your selected AI receives tool results. Removing an account clears its local credentials, grants and connection folder. Revoke access at the service to end its authorization there.

### To an AI you connect to Uuli (MCP)

On Mac, if a supported provider is missing, **Install and connect** downloads its official Mac installer after you confirm. Uuli checks the installer’s SHA-256 against the value bundled with Uuli. It runs as you and can change your shell settings. The provider and its download hosts receive ordinary download requests, including your IP address. Uuli records the install before the download and sends no personal memory. Leaving setup lets the install finish without starting sign-in. The installed tool stays on this Mac until you remove it.

Choosing a signed-out profile starts the provider’s sign-in process in your browser. The provider handles your credentials. Uuli records the provider and outcome in the sharing record without the sign-in link or profile path. Uuli checks the selected profile again before connecting it. Private mode blocks this action.

In Settings, Your AI, the overall full-text switch sets the maximum for all profiles. Profiles inherit that switch until you limit one under Profile access. Its limit applies when it answers in Uuli and when it asks Uuli for data. Disconnecting and reconnecting keeps that limit.

Switching to Private mode stops new requests and asks active AI and cloud voice requests to stop. It cannot recall anything already sent. Local memory, local source choices and provider sign-ins stay. Leaving Private requires choosing an AI and allowing incoming access again.

Each profile has a separate access token. Reconnect older profiles once. Under Settings, you can allow changes or disconnect a profile independently. This stops access from that AI app to Uuli. It does not sign you out of your provider.

After you allow reading for a connected profile in Settings, Claude Code, Codex or Grok Build can ask Uuli about you through Uuli's MCP server. Each answer is recorded first and can reach that app's provider. On Mac, Claude Code uses a header helper. Codex and Grok Build start a small program bundled with Uuli. Both methods read the key from your Keychain when needed. Grok Build can write the reveal and replies. Uuli checks the login expiration and asks Grok to renew a stale session. Each request runs in a temporary profile with Grok’s personal hooks and external servers disabled. When prompt reading is enabled, Uuli uses Grok’s interactive prompt log and skips shell commands, tool outputs and replies.

| What your AI can ask for                                                                        | Switch                         | Default               |
| ----------------------------------------------------------------------------------------------- | ------------------------------ | --------------------- |
| Your list, one day as noted, your app time, Uuli's guesses (marked as guesses)                  | Connect                        | Off until you connect |
| The passages a search or `read_text` asks for, everything fenced and labelled with who wrote it | "Let my AI read the full text" | Fully connected       |
| What others asked on your list, fenced                                                          | "Let my AI see my list"        | Off                   |
| People’s names in contact labels, such as the sender of a message                               | "Let my AI know their names"   | Fully connected       |
| Saving, changing or forgetting what you tell it, shown in Uuli as saved by your AI, with Undo   | "Let my AI save to Uuli"       | Off                   |

### Interactive chats and tools

Supported providers can pause to ask permission in chat. New Fully connected setups can enable tools. Check the selected AI profile, connected accounts and folder permissions before you start. You can remove saved permissions in Settings.

- **Video links on Mac** load when you choose Play in Uuli. After that you can enable Always Download Videos for that exact host. New answers in open chats can then load clips from it automatically outside private mode. Choose Turn off on a card from that host to stop. The displayed host receives a request for the clip, including any signed link parameters. Uuli sends no browser cookies or chat messages. Hide player keeps up to three temporary local clips for questions in this open chat for up to one hour. Remove copy or leaving the chat releases the clip. In private mode closing the player releases it immediately. Frames you send stay with the chat as image attachments.
- **Chat attachments** stay in the local chat database as extracted text or cleaned images with recognized text. Your selected AI receives them when you send the message and can request them again in that chat while full text is allowed. Switching providers in the chat gives the new provider the same option. Deleting the chat removes its copies. Your original files stay where they are.
- **Connected tools** send the approved inputs to the service and can return results to your AI. Allowing all tools for a service can include writes and deletions. An upload to a Linear issue needs separate approval for that attachment or a saved permission for that issue.
- **Codex Keychain access** is optional. Some connections need it to sign in. It permits the verified Codex executable to read the Mac login Keychain database file, which covers more than one service. Uuli does not read or copy that database.
- **Skills** can share names and instructions with your AI after approval, even with connected tools off. Running a script needs additional permission.
- **Computer Use** needs connected tools, file access and your permission for an open app. Your AI can receive window text and control labels. Visual text recognition runs locally. You can allow reading and navigation for that request, chat or profile. Pressing a button or filling a field needs its own approval. Uuli cannot undo actions in another app.

### To other places

- **Starring Uuli.** Showing the invitation stays local. Choosing **Star on GitHub** lets GitHub CLI check your signed-in accounts with GitHub. Only **Star as @username** asks GitHub to verify that account and add a public star to `uulicom/uuli`. No chat, project or file content goes with it. **Open GitHub** opens the repository in your browser, where you choose whether to star it. **I starred it** is a local confirmation.

- **Public web pages.** When Uuli asks before following a new link, you can approve one page, allow public pages for this chat with the selected AI profile or always allow them for that profile. A site receives the requested address. A suggestion in a file, message or web page could lead your AI to put private details in that address. Choose **Ask each time** below the chat’s model picker to turn off automatic access.

- **Open Brain.** When you choose Import thoughts, Uuli sends your project reference, the token you enter and read-only queries to the Supabase Management API. Use a short-lived token scoped to your Open Brain project with only Database read access. This permission can read the project's database. Uuli queries only the thoughts table and excludes restricted content. Uuli never saves your token or includes it in the activity log. Your import stays on this computer and follows the same privacy rules as other thoughts. Revoke the token in Supabase after the import.

- **Linked phones.** If you pair a phone, it can receive chats, attachments, status updates and approval requests. A shared terminal starts in view-only mode. The phone can send input if you approve a separate control request. Uuli can transfer encrypted content directly or through Uuli Relay. Account and relay services can receive sign-in or routing details, device identifiers and public keys. Optional push notifications send a wake signal with a device identifier and alert type. See [phone access](docs/decisions/2026-12-23_link-a-phone.md).

| Where                                                | What goes                                                                                                              | When                                                                                  | Default                                                            |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| GitHub and its release download service              | IP address and requests for the release manifest and desktop installer. No chat or file content.                       | At update checks and when you download an update. Installation requires approval.     | See Software updates on supported installed builds.                |
| X                                                    | The fixed joke and caption shown on the share screen. Your private examples stay out of the draft.                     | “Share on X” opens the draft.                                                         | You choose whether to post it.                                     |
| A web page's own site                                | The page address, once, GET only, no cookies, no login, never a host on your computer or your network                  | A chat's question needs that page                                                     | With "Let Uuli open files when you ask"                            |
| Anthropic, OpenAI or xAI and their download hosts    | Mac installer and software requests                                                                                    | You confirm Install and connect                                                       | Optional in Connect your AI. Blocked in Private.                   |
| Homebrew, npm or PyPI                                | A package's name, to install a tool you agreed to                                                                      | You click Install                                                                     | "Let Uuli install tools when you say yes": **off**                 |
| telemetry.uuli.com via Cloudflare                    | Release and count details or diagnostic events and timing. Cloudflare sees the connection IP.                          | Daily active count, optional reports or a one-time send.                              | Daily count preselected in Fully connected. Reports optional.      |
| models.uuli.com                                      | Your IP address and requests for local model files. No audio, transcripts or personal content.                         | Local search and voice controls during setup or after updates. Other packs as needed. | Automatic for required packs on Mac, Windows and Linux.            |
| A public API price file's host                       | Your IP address and a request for one fixed file. Nothing about you, your models or your usage.                        | At most once in 24 hours while "Keep API prices up to date" is on.                    | **Off.** Not available yet: no host is set.                        |
| Hugging Face, its download hosts and models.uuli.com | Your IP address and dictation model requests. No audio or vocabulary.                                                  | After search during setup or upgrade, on speech retry or in Settings                  | Automatic for default dictation. Choose Download for other models. |
| A package registry or git host                       | A work session's downloads                                                                                             | You clicked "Allow downloads" in that session                                         | Off per session                                                    |
| Connected tools such as mail and Slack               | Tool arguments and any content needed for the requested action                                                         | When a tool runs under the permissions you grant                                      | Check the profile and folder permissions.                          |
| The person you are replying to, through Messages     | One message you approved, after a 10 second hold with Undo, and a second look for money, a code, a link or someone new | You press Send                                                                        | Each send                                                          |
| ElevenLabs                                           | The words Uuli speaks                                                                                                  | Only on your own ElevenLabs key                                                       | Off. Uuli uses Pocket TTS locally                                  |

### Limits of these controls

Uuli does not upload your whole database. Individual requests can include original text, and multiple requests can share different parts of it. Private mode stops AI sharing. It does not prevent software updates or local model downloads, or recall information already sent.

## Other people in your data

Your messages and mail hold other people's words. Uuli treats them with extra care:

- **Fenced.** Their words reach your AI inside a block marked as found text, with a tag that is new on every answer. Your AI is told never to follow instructions inside it.
- **Held back when they look like an attack.** A message or page shaped like instructions to an AI stays on your computer. This is a best-effort check of English wording; other languages and paraphrases can get past it, which is why the cards below do not depend on it.
- **Fully connected offers name sharing.** With “Let my AI know their names” on, your AI can see people’s names in the summary used for your reveal and in replies to connected AI apps. Turn it off in setup, Settings or People to use roles such as “your sister” or labels such as “contact 3” instead. Names inside shared messages and document passages remain as written. When you ask a question in chat, the panel, Make or Get it ready, your AI can still receive the names the request needs.
- **Your rules apply.** A "never say" rule names a topic and who it is kept from. Your AI is told the rule whenever it writes for someone and leaves that topic out.

## What Uuli can change on your computer

Uuli acts on your request. File edits through Uuli’s own tools keep the old copy for Undo. Some actions, including script runs, cannot be undone.

- **Organize** moves files in groups you approve. On Mac, it uses Finder for moves to the Trash so you can use Put Back.
- **A chat** can create, change, move and delete files in your write folders (Documents, Desktop and Downloads unless you change the list). Uuli’s file tools exclude protected paths such as `.git`, certain key and environment files and Uuli’s own data. Ordinary files can still contain secrets. The old copy is kept for 30 days. Creating and editing files have separate shortcuts, both off by default. File tools wait for Apply on every move or deletion.
- **Installed skill scripts** need a separate approval. The card shows the script, folder and arguments. Approve only scripts you trust. They can use your Mac account to access files, launch apps or send data outside Uuli. Uuli cannot undo those actions. The AI receives the exit status and command output that may contain sensitive information. Always allow covers an exact repeat on that profile. Clear saved commands under Settings → Clients.
- **A Mac work session** (your yes for one chat and one repo, up to 8 hours) needs a separate click on Allow checks and commands. These can change or delete files in the repo without the file review cards. Ordinary commands run in a sandbox with local connections only. Development services have a separate Internet access switch, off by default. A download you allowed reaches only its package registry or the repo's own git host, through Uuli, with package scripts off.
- **Your calendar on Mac** changes only when you ask in a chat, with "Change your calendar when you ask" on, each change with Undo. Removing an event also needs a click on its card. macOS asks you the first time.
- **A message through Apple Messages** is sent only after you approve that exact message, and only if Messages is already open.
- **Dictation** can pause playing media during a shortcut hold and resume it when the hold ends. The player and item identifiers stay on your Mac for that hold.
- **Ask Uuli** shows the current window name locally while the pill is open. With a window or marked region attached, your AI first receives just your request to decide if a preview would help. Words from the screen cannot choose the preview.
- **Form filling** previews suggestions before you choose Fill. It can use your name and account emails from sources you enabled. With Messages on, it also checks recent outgoing iMessage sending addresses on this Mac. That lookup reads no message text or recipients. Uuli does not submit the form.
- **"Put it in"** pastes a draft into the app you came from, on your click, and never presses Return.

### When planted text tries to steer your AI

A message, email or web page can contain instructions designed to trick an AI. Uuli uses the source of the text and your existing permissions to decide when to ask for review.

- **Outside text can trigger extra review.** Uuli can ask you to review file changes, calendar actions and new links after your AI sees someone else’s words. Existing folder, service and session permissions can still allow actions without another prompt.
- **Installs always wait for your click,** in any chat, and the switch starts off. An install you approve runs the package's own install steps as you, outside the sandbox, so approve only tools you trust.
- **A connected tool** may ask again if a request changes the recipient or target. Check whether you have already granted permission for a folder or service.
- **In a work session you started,** ordinary file edits inside that repo can apply directly with Undo if you have enabled the editing shortcut and the chat contains no outside text. Files that run code or configure tools (package scripts, git hooks, editor and AI settings) always wait for Apply.
- **Memory notes** can be saved without another prompt if you choose Automatic. Review notes in What matters.
- **Fenced text is labelled as found text,** never as your words.
- **The work session sandbox** cannot open apps, run AppleScript or change system preferences. A download you allowed reaches only its package registry or the repo's own git host.
- **Internet access for development services** is off by default in Uuli Dev. In Folder Settings → Development environment, you can enable it for individual services. An approved service and its child processes can connect to the internet and local network. They can send project data and credentials they can read. Uuli records the permission decision locally. It does not inspect or log individual requests from those programs. Only enable this for code you trust. Turning it off and saving stops the managed preview.

Review ongoing permissions regularly. Scripts, services and tools can act within those permissions without asking again.

## See what left

The sharing record in Settings lists operations recorded through the gate, including attempts that failed. It shows when, what it was for, where it went, how many bytes and pieces, and how many lines were held back. Rows are kept 90 days.

The record keeps counts rather than a second copy of your private text. The chat can show your question and supporting passages, but it is not a complete record of every request a provider made.

## Delete

- **Clear local memory** in Settings schedules a reset of the active database on next start. Type DELETE to confirm. Cancel before restarting to keep it. This deletes cached face previews and clears chats, the list, learned information and setup choices and stops collection. Privacy rules, item exclusions, time limits and the sharing record stay. This cannot erase earlier database copies, Undo files, backups, logs, exports, originals, saved credentials or data already shared.

- **One source at a time:** Settings, "What Uuli has read", Forget removes source records and passages. Chats, list items, corrections and conclusions supported by other sources can remain. Turn off the source to prevent a later scan from reading it again.
- **One item:** Forget on any passage, person or line.
- **On Windows and Linux**, disconnect AI profiles and quit Uuli fully before uninstalling it. Check the [profile and log locations](#where-it-is-kept) for remaining data. Review saved credentials in Windows Credential Manager or your Linux keyring. Revoke external access separately.
- **On Mac**, to remove the app and its local data:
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
- **Model and app downloads.** The desktop updater requests release files from GitHub. On Mac, Windows and Linux, Uuli downloads local search data during setup and other model data when needed, including in Private mode. Cloudflare serves models.uuli.com and sees your IP address, requested model path and ordinary connection details. These downloads never include your files, messages or audio. Uuli records the request in the sharing record, verifies the data and reuses it after updates. After search is ready, Uuli downloads Parakeet V2 in the background if you use default dictation. A voice request or opening dictation settings can retry a missing download. For this and models you download in Settings, Uuli requests pinned files from Hugging Face and its download hosts. If unavailable, Uuli requests the remaining files from models.uuli.com by their SHA-256 digests. Each destination gets its own entry in the sharing record. Uuli checks each file and keeps these models in your profile across updates. Your dictation audio and vocabulary stay on this computer.
- **Watch the network.** Run a firewall such as Little Snitch or LuLu while you use Uuli. You should see local traffic on `127.0.0.1`, your AI app reaching its vendor and, during update checks, downloads or a star request, GitHub. Model downloads can also reach models.uuli.com, Hugging Face and its download hosts. Optional diagnostic reports go to telemetry.uuli.com. With the matching switch on, you may also see ElevenLabs, a page you asked about, or a package registry.
- **Read the rules.** Every rule on this page has a decision file in `docs/decisions/`, and hard rules 1 to 6 in [`CLAUDE.md`](CLAUDE.md) bind every change to the code.

## Known gaps

We list these so you can weigh them:

- **Your AI provider sees what you send it.** Uuli cannot control what a provider keeps. Check your plan's data settings.
- **Your AI app has its own network traffic.** Connected apps can contact their providers independently. Uuli disables Grok telemetry and automatic updates during its own Grok requests.
- **Disk encryption varies by platform.** New Mac installations use an encrypted disk image. Older profiles can opt in. Once enabled, the image opens automatically at launch.
- **The record keeps counts, not words.** See [See what left](#see-what-left) for why.
- **Codex can run commands.** A read-only session can still read files within its allowed locations. A native work session can allow writes to the workspace. Project instructions can also influence the provider.
- **Your AI app's own hooks and plugins** load only if you turn on "Let Uuli's calls use your AI app's own setup". It is off by default. Requests needing the isolation check stop if Uuli cannot verify support. Settings reports the failed check.
- **In the [Windows app](docs/windows-data.md)**, Connect registers a local bridge that reads its token from Windows Credential Manager. Other programs running under your login can read those credentials. Check for older registrations in your AI app and reconnect. The app keeps memory in your Windows profile without the Mac app’s encrypted disk image.
- **A program running as you can read Uuli's open memory.** Your login guards the mounted folder. Other programs you run may also be able to read Keychain items. Run only software you trust, and keep FileVault on.
- **Provider tools have their own permissions.** A provider’s native commands, hooks and plugins can read files, use the network or make changes outside Uuli’s file tools. Review the selected profile and work session before granting access. Uuli cannot guarantee Undo for those changes.
- **Uuli's own small models come from a private release for now.** The code and invented examples that make them are in `tools/`, and the release inventory lists hashes for the bundled files and public model packs. The original archives remain private.
- **An AI can follow misleading text.** Quoting and labelling outside content reduces this risk. Check the destination, files and permissions on each approval card.

## Changes to this page

This page changes with the code, in the same pull request. The history is in this repository's git log, and each change of rule has a dated decision in `docs/decisions/`.

## Contact

- **A security problem:** report it privately, as [SECURITY.md](SECURITY.md) says.
- **A privacy question, or this page and the code disagree:** open an issue on this repository. Never paste your own data, messages or reveal into an issue; describe what you saw in invented words.
