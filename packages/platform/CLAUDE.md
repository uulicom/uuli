# @uuli/platform

Everything Uuli does differently on macOS, Windows and Linux lives here, and nowhere else: where data and logs go, how PATH is read, how a user's tool is found and started, how another app's SQLite database is read, and which features work on which system. The funnel and the core are its users; it imports only `@uuli/contract`.

## What works where: `src/capabilities.ts`

One table says, for every feature that depends on the system, the systems it works on today. A caller checks it before it reads or changes anything: when the feature is off, the caller returns its empty value (null, [], false) and the app shows the reason.

- `available(id, os?)`: true when feature `id` works on `os` (default: this system).
- `capabilities(os?)`: `{ os, machine, features }`. `machine` is the word for the computer (`Mac`, `PC`, `computer`). Each feature is `{ available: true, label }` or `{ available: false, reason, label }`; the reason is `Not available on Windows yet` or `Not available on Linux yet`.
- `FEATURE_IDS` and `FeatureId`: every id. A scanner's id is its `SourceKind`; the rest are short kebab-case names (`system-voice`, `document-word`, `watch-pages`). The type checker rejects an unknown id and a named feature that reuses a scanner's kind.

Where things stand (the table is the truth):

- Windows and Linux have app, system, screenshot, tool, Git, agent, browser and file readers. Both support PDF, modern Word, RTF, OpenDocument, Markdown and text documents, file and link opening, Uuli's local voice, and day notes for supported visits and files.
- Windows also supports the panel's capture and paste in the desktop shell and `file-details` and `voice-study-documents` through `downloadMarks` and `indexedDetails`.
- Linux support and the manual test matrix are in [the preview notes](../../docs/linux-preview.md). The capability table says what the build supports. A locked keyring, unavailable desktop service or missing focus information can still prevent an operation.
- On Windows the `messages` switch reads chat app alerts alone (`alerts`). `imessage`, `whatsapp` and `contacts` are Mac only. `agent-icon` on Windows is only a browser's saved site icon.
- Uuli's own Postgres (`postgres-native`) is on Apple silicon Macs only: elsewhere memory stays in PGlite.
- Everything else is Mac only.

To make a feature work on Windows: add `'win32'` to its row in the same change as the code, and add its id to `ON_WINDOWS` in `test/capabilities.test.ts` (and to `ON_LINUX` too when Linux gets it). A new scanner kind in the contract fails the type check here until it has a row.

## Public API (`src/index.ts`)

- `directInterface(allowLan)` in `src/actions/tailscale.ts` checks Tailscale status against addresses on this computer and can select a private LAN address.
- `os`, `machine`, `osOf(platform)`, `machineOf(os)`, `osName(os)`: the system, decided once at start.
- `dataDir(name, where?)`, `logsDir(where?)`: the folders below. `where` takes `{ os, env, home }`, so tests can ask for another system.
- `userFolder(kind, where?)`, `UserFolderKind`: where an everyday folder really is (`desktop`, `documents`, `downloads`, `pictures`, `music`, `videos`, `screenshots`). See "Everyday folders" below.
- `run(file, args, opts?)`: a child process with an argument array and a time limit; never a shell, never throws. Past the limit it sends SIGKILL, or `opts.killSignal`. Every process the funnel and the core start goes through it, or through `spawnTool`, the SQLite helper, `startSupervised` or `runGrouped` (see "Starting programs on Windows").
- `startSupervised(bin, args, { onLine?, stopSignal?, killAfterMs? })` (`src/supervised.ts`): a long-running helper that never outlives Uuli, only Uuli's own Postgres (`@uuli/postgres`). It runs under a watchdog (this same Node, given a script as a string) that stops it with `stopSignal` (SIGTERM unless set; Postgres uses SIGINT), then SIGQUIT after `killAfterMs` (15 s), the moment this process's end of its pipe closes, a crash or a kill included. The watchdog never keeps this process alive on its own; `stop()` holds it until the helper has stopped. Answers `{ stop(), exited }`.
- `runGrouped(file, args, { cwd, env, ms, signal?, keep? })` (`src/grouped.ts`): one program in a process group of its own; at an explicit `ms` deadline or on `signal` (required with a null deadline) the whole group gets SIGTERM, then SIGKILL 2 s later, and whatever is left in the group ends when it does. Keeps the last `keep` characters of output (256 KB). Never throws. Only a chat's work session uses it, to run `sandbox-exec` (`apps/core/src/lib/server/live/box.ts`; capability `live-commands`, Mac only).
- `powershellJson(script, timeoutMs)` (`src/powershell.ts`): the one PowerShell runner. Runs a fixed script that prints one JSON value and answers it parsed, or null. Always starts `System32\WindowsPowerShell\v1.0\powershell.exe` by full path through `run`, so a `powershell.exe` earlier on PATH never runs. The script goes in as `-EncodedCommand` with `$ErrorActionPreference = 'Stop'` and UTF-8 output; user text goes on stdin, never the command line.
- `src/forge-tools.ts` resolves the fixed Git and code review CLI installations and a minimal environment. No PATH discovery or batch invocation.
- `pathDirs(home?)`, `pathList()`, `combinePath(os, base, home, env?)`, `delimiterOf(os)`: the folders a user's tools live in. `pathDirs` is for finding a tool, `pathList` is the PATH a child is started with.
- `spawnTool(name, args, opts?)`, `findTool(name, dirs, os?)`, `toolIn(dir, name, os?)`, `npmShimScript`, `envPath`: finding and starting `claude`, `codex`, `git`, `npm`.
- `queryRows(path, sql, opts?)`, `queryText(path, sql, opts?)`, `realText`, `withCopy(source, fn)`, `isDenied`: reading another app's SQLite database.
- `cloudOnly(paths)` (`src/cloud.ts`): paths whose contents are not on this PC, so opening one would download it. On Windows, file attributes through koffi (`RECALL_ON_DATA_ACCESS`, `RECALL_ON_OPEN`, `OFFLINE`), read without opening; always empty elsewhere. When attributes cannot be read at all, it logs once and counts every path as cloud-only, so readers open nothing and Organize moves nothing. The documents, manifest and PowerShell profile readers, the git scanner (`.git/HEAD`, `.git/index`, pack files) and Organize ask it first; a new reader of file contents must too.
- `downloadMarks(paths)`, `isDownload(mark)` (`src/downloads.ts`): Windows' Mark of the Web (`Zone.Identifier`: `ZoneId`, `HostUrl`, `ReferrerUrl`). Answers `{ marks, unknown }`: a path with no stream is in neither; a cloud-only path is never opened and is `unknown`, as is any path whose read fails; off Windows every path is `unknown`. `isDownload` is true for any zone but this computer (0) and for any mark with an address or an unreadable zone, intranet and trusted sites included, matching the Mac, which leaves out every file with a download address. The Mac's own attributes stay with the funnel.
- `indexedDetails(paths)` (`src/media.ts`): what the Windows Search index holds per path: duration, pixel size, camera model and author count (never names). One PowerShell run asks by `System.ItemUrl` (paths on stdin), 50 paths a query (the index refuses about 100 as too complex), answers mapped back case-insensitively. Never by `System.ItemPathDisplay`, which can name a folder differently from the disk. Opens no file. A folder outside the index gives nothing; null when the index does not answer (service off, PowerShell failed, past 30 s) and always off Windows. A just-written file takes a second or two to appear. Tests needing the real index skip, with the reason, where it does not answer.
- The actions below, and `unavailable(id, os?)`, `isUnavailable(value)`, `Unavailable`.
- `isSandboxed(env?)` (`src/sandbox.ts`): true under `node --test` (`NODE_TEST_CONTEXT`) or with `UULI_SANDBOX` exactly `1`. Tests, the eval and a hand-check server run sandboxed. In a sandboxed process the platform wraps `globalThis.fetch` so a request to any host but this computer rejects before DNS (nothing in Uuli's server sends any other way); secrets stay in memory; `accountFullName` answers unavailable. The core refuses its AI app, Connect's commands, the panel's clipboard and a send; the funnel refuses a scan with no home and starts no AI app in `detectAgents`. Loading the bundled models is never refused.

## Actions: `src/actions/`

`windowsPdfPreview` renders a single temporary page with Windows.Data.Pdf through hidden PowerShell. Linux uses `linuxPdfPreview`. Both return only a bounded PNG. `openBrowserFile` asks the system for its HTTPS handler and checks the saved file again before dispatch.

Everything the core asks the system to do or tell it, one function each. Each checks its capability row first; where the feature does not work it runs nothing and answers `{ unavailable: true, reason }` (`unavailable(id)`), and the caller passes that on or treats it as its empty value. Windows is under the table.

| Action                                                                     | Row                                      | On the Mac                                                                                                                                                                                  |
| -------------------------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `openItem(target, { timeoutMs? })`                                         | `open-item`                              | `open` (5 s; setup's System Settings panes pass 8 s). Windows: `ShellExecuteW` for files, quoted Explorer arguments for links. Linux: `xdg-open`                                            |
| `showInFolder(path)`                                                       | `show-in-folder`                         | `open -R`. Windows: `SHOpenFolderAndSelectItems`. Linux: FileManager1 or open the parent folder.                                                                                            |
| `openApp(bundle, link?)`                                                   | `open-app`                               | `open -b <bundle id>`, only on the user's click on a list item's "Open in"; the id is letters, digits, dots and hyphens, and a link is a `scheme://` address that app opens (`openAppArgs`) |
| `addToCalendar(icsFile)`                                                   | `add-to-calendar`                        | `open -a Calendar`                                                                                                                                                                          |
| `systemVoices()`, `speakToFile({ voice, textFile, wavFile })`              | `system-voice`                           | Unavailable                                                                                                                                                                                 |
| `speakWithModel({ program, folder, config, voice, text, wavFile })`        | `uuli-voice`                             | Kyutai's Pocket TTS program from `@uuli/models` (`generate`, in the model's folder, offline, 60 s): the same on Windows and Linux                                                           |
| `readSecret`, `saveSecret`, `deleteSecret`                                 | `secrets`                                | `security` (login Keychain); the value saved goes on stdin                                                                                                                                  |
| `trashFiles(paths)`                                                        | `organize-trash`                         | Finder through `osascript`, so Put Back works                                                                                                                                               |
| `filesInUse(paths)`, `lockedFiles(paths)`                                  | `organize-in-use`                        | `lsof`, `stat -f %Sf`                                                                                                                                                                       |
| `frontApp()`, `frontWindowTitle({ allowedOnWindows, expectedApp, pages })` | `watch-front-app`, `watch-window-titles` | `lsappinfo`, `osascript` (System Events)                                                                                                                                                    |
| `pasteInto(bundle, text)`                                                  | `panel-paste`                            | `pbpaste`, `pbcopy`, `osascript`; answers `pasted`, `no-app`, `denied` or `failed`. Windows: the shell pastes, see below                                                                    |
| `accountFullName()`                                                        | `account-name`                           | `id -F`; in a sandbox nothing runs and it answers unavailable. Windows: the account's display name, see below                                                                               |
| `sendMessage(handle, text)`                                                | `send-message`                           | `osascript` to Messages, only when Messages is running (`pgrep`), the handle and text as script arguments; answers `sent`, `not-running`, `bad-handle`, `denied` or `failed`                |

**On Linux**

- `src/actions/front-linux.ts` checks session state, then the top-level active window through AT-SPI on Wayland or `xprop` on X11. Window titles require a second request for the same app. Missing or ambiguous focus returns nothing.
- `src/actions/files-linux.ts` uses the freedesktop home Trash. Moving and restoring require a same-filesystem rename with `RENAME_NOREPLACE`. Leave the file in place if that guarantee is unavailable.
- Windows isolated handoffs use `src/actions/git-windows.ts`. The local adapter reads SHA-1 loose and packed Git objects through two virtual filesystem roots and a private index for pass snapshots. A new checkout has its own Git registration, index and branch. No Git executable, hooks, shell, repository filters, network or ACL changes are involved. Preserve the caller’s separate cleanup confirmation. Refuse unsupported formats, sparse or conflicted indexes, linked files and redirected directories. Never fall back to unrestricted Git. See `test/git-windows.test.ts` and `apps/core/test/projects.test.ts`.
- `src/actions/git-linux.ts` constructs only the Git operations checked by `apps/core/src/lib/server/live/worktree.ts`. The system Git and Python launch under Landlock ABI 3 or later and libseccomp. Deny missing prerequisites. Never fall back to an unrestricted Git process. See `apps/core/test/linux-worktree.test.ts`.
- `src/actions/media-windows.ts` uses Windows.Data.Pdf and System.Drawing for single-page previews, image conversion, centered crop and resize. The fixed PowerShell script receives paths as data on stdin and writes a fresh image without metadata.
- `src/actions/media-linux.ts` selects a known distro font and renders single-page PDF previews through Poppler. Image operations use GdkPixbuf and validate size and format. The caller owns file access and the private scratch directory.
- `src/actions/secrets-linux.ts` talks to the user's Secret Service through `secret-tool`. Secrets go through standard input. Never use a disk fallback.
- Test in a private home with its own session bus. See `test/front-linux.test.ts`, `test/files-linux.test.ts` and `test/secrets-linux.test.ts`.

**On Windows** (`src/actions/win32.ts` and one file per action):

- `win32.ts` loads `koffi` dynamically for Windows API calls. Its native library ships as `@koromix/koffi-win32-x64` or `@koromix/koffi-win32-arm64`. Linux loads its own architecture package for the safe Trash rename.
- Secrets: Credential Manager. The target is `<service>:<account>`, so two accounts never overwrite each other; the blob is UTF-8 and persists on this PC only (`CRED_PERSIST_LOCAL_MACHINE`, never roams). Any program running as the same Windows user can read it: Credential Manager has no per-app access, unlike the Mac Keychain, where each item lists the apps that may read it.
- A strict Windows credential read treats only error 1168 as a missing item. Other failures stop a refresh. See `apps/core/src/lib/server/connections/windows-vault.ts` for multi-part account credentials.
- Choosing a project uses a fixed PowerShell script that shows the Windows folder picker. Cancel returns no folder.
- System voice: `System.Speech` through PowerShell, only when the user asks Uuli to speak or lists voices. The user's text goes on stdin as JSON with every non-ASCII character escaped, because PowerShell 5.1 reads stdin in the OEM code page.
- Show in folder: `explorer.exe /select,"<path>"`. The argument is passed verbatim (`windowsVerbatimArguments`), because Explorer splits at commas and Node quotes only paths with spaces. Adding to the calendar opens the `.ics` file with the default calendar app.
- Recycle Bin: `IFileOperation` through PowerShell, so Undo can put a file back (the action renames it back from the bin and deletes the bin's own record, what Explorer's Restore does). When Windows cannot recycle a file (a network path, a drive with no bin), both `SHFileOperation` and `IFileOperation` delete it for good without a word. So a progress sink aborts any delete whose flags do not include "recycle if possible"; that file stays where it was.
- In use and locked: a file is in use when opening it with no sharing fails with error 32 or 33; locked is the read-only attribute.
- Front app: the foreground window's process, named from its file description (cached), through koffi. With the screen locked there is none and it answers null. `windowsIdleMs()` uses `GetLastInputInfo` and the elapsed tick count. The watcher treats missing timing data as away.
- Window title: only with the person's yes. The Mac needs the Accessibility grant; Windows has no such step, so the core's "Note window titles" switch (off until answered) is the yes, passed as `allowedOnWindows`. `front.ts` reads nothing on Windows without it, the title must still belong to the sampled app, browser titles need the pages switch, and `index.ts` exports no other way to the title. `test/front-gate.test.ts` proves it on every system (`mock.module`, hence `--experimental-test-module-mocks`).
- Paste and capture: the desktop shell does them (`apps/desktop/src-tauri/src/overlay/win32.rs`). Windows lets only the program in front bring another window forward, and at the click that is the shell, not the background core. So `pasteInto` runs nothing on Windows and answers `failed`; nothing calls it there.
- Account name: `GetUserNameExW(NameDisplay)` from `secur32.dll` through koffi (`src/actions/account-windows.ts`); '' when there is none or the call fails, never an error. Checked on a Microsoft account (`test/actions-windows.test.ts`); a local account is not yet checked.

**A keychain of its own** (`useSecretStore`, `memorySecrets`, `secretStore`, `SecretStore` in `src/actions/secrets.ts`): a process that is not the app (a test, the eval) can put a store in the system keychain's place, so it never reads or writes the login Keychain or Credential Manager. A set store answers `readSecret`, `saveSecret` and `deleteSecret` after their capability check, so where `secrets` does not work they still answer `Unavailable`. In a sandbox with no store set, `secretStore()` gives one kept in memory, the same one for the life of the process, so no sandboxed process reaches the system keychain; the eval's judged run sets its own. The Credential Manager test calls `src/actions/secrets-windows.ts` directly for that reason. On the Mac `saveSecret` gives `security -i` the whole `add-generic-password` command on stdin, each word in double quotes, never as arguments, since any account can read a process's arguments with `ps`; a field with a line break is refused.

A command past its limit is stopped with SIGTERM (`runAction`); the app in front, its window title and the calendar use `run`'s SIGKILL. Windows has no signals, so either stops the process the same way. To make an action work on another system: add its branch here and the system to its row in the same change.

## Starting programs on Windows

- `src/ssh.ts` and the native SSH terminal preserve `ProgramData` on Windows. When the system scanner reports an unsupported key exchange with no key, retry discovery only with Git for Windows’ `usr/bin/ssh-keyscan.exe` under the system drive’s Program Files. Reject redirected paths. Keep the system SSH client for connections and require the same reviewed ED25519 fingerprint.

Windows reads a path that starts with `/` (`/usr/bin/mdls`), or with a single `\`, from the root of the current drive, and any signed-in account may create a folder there. So another account could put a program at `C:\usr\bin\mdls.exe` for Uuli to run as this user. On Windows, therefore:

- `run` never starts such a path (`rootedWithoutDrive` in `src/exec.ts`). It answers as for a program that is not there (`ok: false`, `code: null`) and logs one line per path. The funnel's runner is this `run`; the core's Mac-only helpers (Defender, People, the agent icon's Mac commands, setup) call it too.
- `findTool` skips a PATH folder from the drive's root, and `spawnTool` starts only what `findTool` found. A tool not found gets the `error` (ENOENT) and `close` Node gives for a missing program, without Windows searching the working folder.
- For Codex, check the standalone CLI at `%LOCALAPPDATA%\Programs\OpenAI\Codex\bin\codex.exe` if the normal Windows search misses it. The installer can change the bin junction while Uuli is running. Keep restricted searches and sandboxes isolated.
- For Claude Code only, when the normal Windows search misses, Uuli checks Claude Desktop's versioned runtimes in local app data (Claude-Data and the package cache) and roaming app data. Pick the newest complete version again at launch. Never add its folder to PATH or start the graphical app. The CLI checks its own sign-in.
- macOS and Linux are unchanged: there `/` is the one root, and only an administrator writes to it.

`test/exec.test.ts` proves it with a copy of `whoami.exe` named by a path with no drive.

## Per system

|        | macOS                                                                                                | Windows                                                                                             | Linux                                     |
| ------ | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| Data   | `~/Library/Application Support/<name>`                                                               | `%APPDATA%\<name>`                                                                                  | `${XDG_DATA_HOME:-~/.local/share}/<name>` |
| Logs   | `~/Library/Logs/Uuli`                                                                                | `%LOCALAPPDATA%\Uuli\Logs`                                                                          | `${XDG_STATE_HOME:-~/.local/state}/Uuli`  |
| PATH   | the login shell's, plus Homebrew, `/usr/local/bin`, `~/.local/bin`, `~/.claude/local`, `~/.grok/bin` | the process's, plus `~\.local\bin`, `%APPDATA%\npm`, `~\.claude\local`; repeats dropped in any case | as macOS                                  |
| Tools  | started by name                                                                                      | a `.exe`, or the Node script an npm `.cmd` launcher names, run with Node                            | started by name                           |
| SQLite | `node:sqlite`, read-only, in a child Node process                                                    | the same                                                                                            | the same                                  |

## Everyday folders: `userFolder` in `src/dirs.ts`

Never build `join(home, 'Desktop')` outside this package: on Windows, OneDrive or a policy often moves Desktop and Documents, and on Linux `user-dirs.dirs` may rename them. `userFolder(kind, { home })` answers a promise of the path:

- macOS: `~/Desktop`, `~/Documents`, `~/Downloads`, `~/Pictures`, `~/Music`, `~/Movies`, always.
- Windows: the values `Desktop`, `Personal`, `{374DE290-123F-4565-9164-39C4925E467B}` (Downloads), `My Pictures`, `My Music`, `My Video` of `HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders`, with `%VARIABLES%` expanded. The key is read with `reg export` into a temp file, since `reg query` prints in the console's code page and loses letters such as `ö`. A good read is kept for the life of the process. A failed one (no usable temp folder, no key) is not: every folder falls back for that call, and the next call tries again.
- Linux: `XDG_*_DIR` from `${XDG_CONFIG_HOME:-~/.config}/user-dirs.dirs`.
- Anything missing falls back to the usual name under the home folder (`Videos` on Windows and Linux).
- On Windows, `redirectedFolder` checks whether a known folder is outside the home, on a share or reached through a directory link. On a fresh setup, leave those folders out of automatic reads until the person selects them.
- `screenshots`: on Windows the `{B7BEDE81-DF94-4682-A7D8-57A52620B86F}` value (the Screenshots known folder, often in OneDrive). Without it, and always on macOS and Linux, `Screenshots` inside the pictures folder above. The Mac saves screenshots to the Desktop by default; its reader counts them through Spotlight and does not ask here.
- A home that is not the user's own (a synthetic person's, `UULI_SCAN_HOME`) is never looked up in the registry: on Windows its folders are always under it; on Linux its own `.config/user-dirs.dirs` is read. The caller passes the home it already reads.

The path may not exist; the caller checks. Names shown to the person stay "Desktop", "Documents", "Downloads".

## Contracts

- SQLite runs in its own child Node process per query (`docs/decisions/2026-11-20_sqlite-runs-in-its-own-process.md`).
- `queryRows` returns what `sqlite3 -json` would after `JSON.parse`; `queryText` what its list mode prints (NULL as empty text, REAL as `%!.15g`).
- A failed query returns SQLite's own message, so each caller keeps its own check for "denied" and "unable to open".
- Databases open with `readOnly: true`. No caller opens with `immutable` (People runs the Mac's own `sqlite3`), so the helper has no such option.
- macOS and Linux start a tool by name; only Windows resolves it first, and starts nothing it did not resolve; nothing passes through cmd.exe (`docs/decisions/2026-11-19_windows-starts-only-tools-it-found.md`).
- On Unix the desktop supplies its interactive login PATH to the core. Outside the desktop, the platform asks the shell with the same start and end markers, falling back to login only and then the inherited PATH. Sandboxed tests use the inherited PATH. Discovery and child processes use the same absolute folders in the same order.
- `withCopy` copies the database with its WAL and journal into a fresh temp folder and always deletes it, a timed-out read included: a query past its limit answers only once its killed process has ended, since Windows will not delete a file a query still holds. A delete that still fails (a process that outlived its kill by 5 s) is left behind rather than failing the read.

## Traps

- node:sqlite has no interrupt: a query can be stopped only by ending the process it runs in. That is why each query has its own process; never move it into a worker thread (a timed-out query there kept the app from exiting).
- `NODE_OPTIONS` with a debugger bootloader stalls test runs; unset it.

## Run

From the repo root:

1. Tests: `npm test -w @uuli/platform` (the tool tests run on Windows only and are skipped elsewhere).
2. Types: `npx tsc -p packages/platform/tsconfig.json`
3. Format: `npx prettier --check packages/platform`

`test/actions.test.ts` checks every action whose feature is off answers unavailable (skipped on the Mac); `test/actions-windows.test.ts` runs the Windows actions on Windows and the SIGTERM rule (skipped on Windows, which has no signals).

- `src/actions/checkpoint-git.ts` uses the restricted file and tree adapters for local turn refs. Only an explicit Stage or Unstage can replace the checkout index. The replacement is built in private and checked against the original under Git's index lock.
- `src/actions/git-windows-team.ts` saves and merges team branches on Windows without starting Git. `git-windows-merge.ts` merges lines over exact bytes. `git-windows-update.ts` journals each change so a stopped one can be resumed or undone. `git-windows-lock.ts` holds Git's locks and releases only its own. `git-windows-clean.ts` identifies and deletes a reviewed checkout. `test/git-windows-merge.test.ts` stops a merge at every disk change. See `docs/decisions/2027-01-01_windows-team-merges.md`.
