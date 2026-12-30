# apps/desktop

- `src-tauri/src/pty.rs` owns project shells and scrollback. Only the main chat window with an authenticated checkout grant can control them. See `docs/decisions/2026-12-27_project-terminals.md`.

- `src-tauri/src/acp_windows.rs` isolates reviewed standalone ACP agents in their own Internet-client AppContainers. Only the new scratch directory receives access. The MCP helper runs inside the same job and relays through a local pipe to Core for approval. Keep credentials, worktrees and loopback out. See `docs/decisions/2026-12-27_windows-acp.md`.
- `src-tauri/src/claude_windows.rs` isolates Claude startup in Windows Daily Dev. Temporary read access is limited to the pinned login and executable for one AppContainer. Keep project commands offline.
- `src-tauri/src/project_box.rs` handles the private `--uuli-project-box` launch before starting a UI. Windows project commands use a unique AppContainer with no network capabilities and a kill-on-close job. Linux requires Landlock ABI 6 and seccomp. Both receive clean environment variables and disposable files from Core. An approved Auto team can also use its registered Git checkout. Validate the marker, registration and team branch before granting access. Fail closed on missing isolation. Never retry via an unrestricted shell.

- `scripts/dev-all/CLAUDE.md`. How to update and verify Daily Dev across Mac and the Parallels guests.

Uuli for the Mac. It also builds unsigned Windows x64 and Arm64 previews (`docs/decisions/2026-12-22_windows-preview.md`). A Tauri v2 shell in Rust that runs the core server
(`apps/core`, built with adapter-node) on a bundled Node and shows it in a
window. The app ships for Apple Silicon, macOS 13 or later. Bundle id
`ai.uuli.desktop`. Its own pages are `loading/index.html` and the pill's stage, `loading/stage.html`.

The shell also builds and runs on Windows x64 and Arm64 (`npm run shell`, a debug
build on the stage, and an installer from `npm run bundle:windows`). Each difference is a `cfg`
in the Rust and is named below. The Linux preview builds native RPM and Debian
packages on its target architecture (`npm run bundle:linux -w @uuli/desktop`).
See [the Linux preview](../../docs/linux-preview.md) for prerequisites and smoke tests.
It runs the server and Node from its private resources, uses the system keyring and
keeps microphone permission in memory. Closing the main window asks once whether to minimize or quit. Ctrl+Q quits even without a tray. Wayland
has no global panel shortcut, and Linux never captures selections or pastes.

## Windows preview

See `docs/desktop-drafts.md` for Azure signing on main and Linux draft packages. See `docs/windows-preview.md` for setup, release checks and known gaps. `scripts/bundle-windows.ts` uses the Node architecture for the Rust target, checks the stage, then builds a current-user NSIS installer. `scripts/windows-models.ts` limits shipped files to the runtime marker, x64 speech engine, notices and approved voice. Pocket TTS uses x64 on both targets. The Windows resource compiler comes from the installed SDK, including when shipping x64 from an Arm host.

`scripts/windows-sample.mjs` starts a fictional home on port 4688. It has no tray or panel shortcut. Closing the sample exits that process and lets the launcher remove its own temporary folder. The regular app still uses 4600.

`scripts/windows-ui.mjs` runs that sample in the packaged Windows shell and attaches only to its temporary WebView2 profile. Playwright Core is a development dependency. See `docs/windows-qa.md` for coverage and remaining checks.

## Keep Awake

Only the main window can start and change an idle sleep assertion (`src-tauri/capabilities/awake.json`, `src-tauri/src/awake.rs`). The adapters use IOKit on Mac, a Windows power request handle or a dedicated session bus connection to GNOME on Fedora and Ubuntu. The native watchdog checks time and battery even when the window is hidden. Quitting releases the assertion. No helper runs and no power settings change.

## Memory on a Mac

In the installed app `vault.rs` opens a Keychain-protected APFS image for new profiles. `migration.rs` runs offline only after an existing user schedules it in Settings and enters a backup password twice. Compare the reopened backup and target with the old profile before swapping folders. Abort on mismatches, links, a live database or mount failure. Optional LocalAuthentication asks at launch only. The ignored Rust tests under `vault::` mount disposable images without using the login Keychain.

The pill forwards native memory pressure levels to the core in both builds. See `docs/decisions/2026-12-16_speech-memory.md`.

## Uuli Dev on a Mac

Keep a clean checkout of `main` and fast-forward it from origin. Start each feature on a separate branch in a linked worktree from that revision, including features developed in Uuli. Run checks there. To preview a feature, quit Dev and run the install and open commands from that feature's worktree. Check the checkout name in the mint Dev label. After merge, fast-forward main and run the same commands there. Never copy the diff onto the baseline.

- While Dev is open, `npm run dev:build -w @uuli/desktop` builds, signs and verifies a temporary copy in this checkout’s ignored stage directory. It removes that copy after verification and leaves the installed bundle and running sessions untouched.
- Run `npm run dev:install -w @uuli/desktop` from the checkout you want to work in. It builds a debug shell with the identifier `ai.uuli.desktop.dev` and signs it locally. Set `UULI_DEV_SIGNING_IDENTITY` or save the public fingerprint of your Apple Development certificate in `~/.config/uuli/dev-signing-identity` for a consistent signing identity across builds. The environment variable takes precedence. The signed Dev bundle includes the matching screen helper. A missing configured certificate stops the install before replacing the app. Otherwise the installer uses an ad hoc signature and macOS may require a new Accessibility grant after a rebuild. Open **Uuli Dev** in Spotlight or run `npm run dev:open -w @uuli/desktop`. Quit Dev and repeat the install after moving the checkout or changing Rust, the app bundle or Node. Svelte edits reload in place.
- Daily Dev uses port 4610, a database in `~/Library/Application Support/Uuli Dev`, and `~/Library/Logs/Uuli Dev/core.log`. It leaves both the installed app's `Uuli` and the older browser workflow's `Uuli (dev)` data alone. Run `npm run dev:fresh -w @uuli/desktop` to test onboarding on port 4611 with a new system temporary folder on each launch. The OS may retain temporary files after quit. Keep just one Fresh Start window open.
- Look for the mint **Uuli Dev** label and DEV Dock badge. Closing Fresh Start quits that copy. Closing or quitting Daily Dev leaves active chats and managed previews in the signed local runtime. Reopen the same build to see progress or stop work. After 30 seconds of confirmed inactivity with no window the runtime exits. Wait for it to exit before reinstalling Dev. A Mac restart or loss of the core itself interrupts work. Installed Uuli keeps the login item, Control Option U and the menu bar. Each Dev profile has its own pill with a mint border that matches the Dev banner. The production pill has a violet border. Daily Dev starts left of top centre and Fresh Start starts to the right. Each keeps visibility, position and its Ask Uuli and Dictation shortcuts in its own `pill.json`. Choose a different shortcut for each running copy. Daily Dev and Fresh Start both run the watcher and abilities while open. Each profile follows its own source permissions, collection switch, pause setting and AI sorting choice. If multiple copies are running, each can use your AI plan to sort the same messages. Explicit reads, AI requests and actions in either profile can still use this Mac and your provider plan.
- The debug shell starts Vite from this checkout. It gives the server a random sign-in key on stdin just like the installed app. Each window has its own port-specific cookie. Keep the launcher changes present when switching branches.
- Dev's Connect checks the selected Claude Code, Codex or Grok Build login and stores the choice in the Dev database. Dev can ask that AI using its own context and per-turn tools. Dev refuses inbound `/mcp` and never replaces the user-wide `uuli` registration. Use the signed app or an isolated test server to test inbound MCP. Dev keeps Uuli secrets in process memory.

## What the shell does

1. On Windows, first: when another Uuli runs, the dev shell included, a second one
   brings that one's window forward and quits before it starts anything
   (`tauri-plugin-single-instance`, `src/main.rs`). Only on the default port: a
   shell given another `UULI_PORT` runs beside the first on purpose (`one_instance`
   in `src/env.rs`). macOS keeps one copy of an app opened from the Finder or the
   Dock itself, so the Mac has no such step. Then the shell shows the loading window and checks port 4600 (or `UULI_PORT` from its own environment).
   If anything answers, the window explains the conflict and offers a diagnostic export.
2. Reads the interactive login shell PATH (`$SHELL -l -i -c`, then login only on failure, five seconds per attempt), then
   adds `/opt/homebrew/bin`, `/usr/local/bin`, `~/.local/bin`, `~/.grok/bin` and
   `~/.claude/local` if missing. Discovery and execution use this same PATH. Windows has no login shell: the shell's
   own PATH, plus `%USERPROFILE%\.local\bin`, `%APPDATA%\npm` and
   `%USERPROFILE%\.claude\local` if missing.
3. Makes this launch's key (32 bytes from the system's random source, as hex,
   `server::new_key`), starts Node (env in the table below) and writes the key
   as the first line on Node's stdin. Asks `GET /api/health` every half second for up
   to 90 seconds. On a 200 the installed desktop starts background update checks (see Desktop updates below).
   When startup continues, the main window opens on the server's
   `/sign-in?key=...&to=/` (`server::sign_in`), which sets the window's cookie
   and goes on to Home, and the loading window closes.
   On Linux, `renderer.rs` receives the first screen signal, checks the print dialog’s image loader and watches the separate WebKit process. An unexpected exit clears any pending microphone press and opens the local sign-in again. A second exit within a minute asks before reloading. See the Linux preview notes for the ARM64 Wayland graphics setting.
   The loading window shows the current step, elapsed seconds and any startup problem.
   After ten seconds on a step or on an error, Export diagnostics saves a new local JSON file
   in a location the user chooses. A terminal failure keeps the window up until the user quits.
4. Drops Node’s stdout and writes only approved stderr categories to `~/Library/Logs/Uuli/core.log`
   (Windows: `%LOCALAPPDATA%\Uuli\Logs\core.log`), with its own lines
   prefixed `uuli:`. Past 10 MB the log moves to `core.log.1`
   when Node next starts. Restarts Node when it dies: after 1s, 5s, then 30s,
   at most 5 times in 10 minutes. Later failures after the window opens keep the error dialog and quit. The window
   reloads after a restart, through the sign-in again, with the same key.
5. Holds Node's stdin open, so Node exits whenever the shell dies, Force Quit
   included. On Mac, Quit hides the windows, then a worker stops the core and
   closes the vault before asking the shell to exit. Log only their elapsed times.
   On quit send SIGTERM to Node, wait up to 10 seconds, then send SIGKILL. A
   SIGTERM, SIGINT or SIGHUP to the shell quits the same way. Windows has no
   SIGTERM (`src/server/windows.rs`): on quit the shell closes Node's stdin,
   gives it up to 10 seconds, then ends it. Node also runs in a job object
   that ends it with the shell, even from Task Manager, and runs with no
   console window. Ctrl+C, Ctrl+Break or closing the console quits the way
   the menu does; a second Ctrl+C ends the shell at once.
6. The panel (`src/overlay.rs`). The menu bar item "Ask Uuli about this app" and Control Option U (`tauri-plugin-global-shortcut`) note the front app, its window, the selection and the focused field, then open the floating `panel` window (always on top, every Space, 420 by 560, top right) on the core's `/sign-in?key=...&to=/panel` with that context in the fragment, which the redirect to `/panel` keeps. The panel signs in each time, so it never depends on sharing the main window's cookies. If the shortcut is taken, the shell logs it and runs without it; the menu item still works.
   - On the Mac: Accessibility through System Events (osascript). Command C once, clipboard restored, only when the clipboard holds plain text. "Put it in" is the core's job (`apps/core` `overlay.ts`). In `npm run shell` macOS asks Accessibility for the terminal instead.
   - On Windows (`src/overlay/win32.rs`): it notes the front window itself, its program (`bundle` is the file name such as `notepad.exe`, `app` the name without `.exe`) and title, and nothing when the front window is Uuli's. Selection and field come from UI Automation (`src/overlay/uia.rs`; nothing from a password box).
   - The key rule (`may_press_keys_in`): the shell presses a key in another app only when the focused control is a text box the person can type in (UI Automation Edit or Document, not read-only, not a password box), the window is not a known terminal (console, Windows Terminal, mintty, ConEmu, PuTTY), and the control is not xterm.js's input. When UI Automation does not say, it presses nothing. The control may belong to another program when its window sits inside the person's window and is not a terminal's (`in_window`), which covers Store apps and WebView2 apps. Why: a terminal reads Ctrl+C as "stop" and runs each pasted line. An unknown terminal gets no keys only because it reports no editable text box.
   - Copy: when the control does not expose its selection and the rule allows, the shell waits for the shortcut's keys to be released, presses Ctrl+C once and restores the clipboard, only when everything on it can be put back.
   - "Put it in" on Windows is the shell's (`paste_draft`), since only the program in front may bring another window forward. It answers `terminal` or `not-a-text-box` when the rule said no; `clipboard-kept` (writes nothing) when the clipboard cannot be restored; `denied` for a program running as administrator. Otherwise it puts the draft on the clipboard (kept out of history and the cloud clipboard), brings the window forward, checks the rule again on the newly focused control, presses Ctrl+V once with the window confirmed in front, and restores the clipboard 1.2 seconds later unless the person copied since (`src/overlay/clipboard.rs`).
   - The pill, on the Mac (`src/pill.rs`, `docs/decisions/2026-12-11_the-pill-sees-the-window-when-you-ask.md`). Once the core answers, the shell opens the `pill` window on the core's `/pill` page (through the sign-in, again after a restart) and a hidden `stage` window on its own `loading/stage.html`. Both are see-through, with no title bar, and are made panels that never make Uuli the app in front and show over every Space, full screen ones too (`pill/native.rs`: the window's class is changed to an `NSPanel` subclass in place, with the non-activating style; if that ever would not fit, the pill stays a plain floating window and the log says so).
     - A thread has the main thread look every 120 ms (every 16 ms while dragging or marking): the app in front (`NSWorkspace`), the pointer, and the pill's place. It tells the page by calling `window.__uuliPill` (`front`, `hover`, `anchor`, `region`, `open`, and `away` when the mouse button went down anywhere but on the pill, counted by macOS so a quick click is not missed): a page in a window that is not in front hears no pointer.
     - Places: `pill/place.rs`. Five spots on each edge of a screen's free part (below the menu bar and the notch, above the Dock); top centre is the default. On the top the pill hangs down from its spot, on the bottom it stands up, on a side its closed row stays put as it opens. Kept in `pill.json` in Uuli's data folder with the display and whether the pill is shown.
     - With several displays the pill follows the front window by its largest visible intersection, keeping the same edge and slot. Focus changes in one app count too. Leave the pill alone during drags, marking and keyboard input.
     - Dragging: the page calls `pill_drag`; the folded circle stays centred under the pointer. The stage shows the twenty circles at their actual landing positions. Releasing lands on the nearest circle. For + Region, `pill_pick` opens the drawing stage. Done returns strokes through `stage_done`. The shell computes the crop and sends both to the page in global display points. Escape cancels. The shell reads no screen: the core takes the picture.
     - The page's commands (`capabilities/pill.json`, only the `pill` window, on the core's origin: Tauri checks the caller by origin, so a path in the pattern matches nothing): `pill_ready`, `pill_spoken` (saves Speak replies), `pill_size`, `pill_drag`, `pill_pick`, `pill_keys`, `pill_release` (hands the keys back to the app in front), `pill_cloak` (hides the pill for a region's picture), `pill_title` (just the focused window title for the app in front through Accessibility). The stage's one command is `stage_done` (`capabilities/stage.json`, the shell's own page only).
     - The main and pill windows share `voice_inputs`. It lists Core Audio input devices and saves the microphone UID and name in this profile’s `pill.json`. An empty UID returns to System Default. The selected device is set on the recording engine’s input unit.
     - `src/pill/playback.rs` runs the fixed `playback.js` script during a physical Dictation hold. The shell closes its input on release or cancellation. If a paused browser owns Now Playing, target the running Spotify process and confirm the same paused track before resuming. See `2026-12-11_the-pill-sees-the-window-when-you-ask.md`.
     - In the Mac app and signed Dev launcher, `pill_launch` in `src/pill/audio.rs` and `launch.m` binds an installed app lookup to the completed Ask recording, focus and key count. `src/pill/app_matches.rs` decides when to reuse or revisit a remembered app. `pill_window` in the same module and `window.m` use that same one-shot authorization for window controls. For minimizing all and placing a launched app, see `docs/decisions/2026-12-16_voice-workspace-in-dev.md`. The shell sends memory pressure changes to the pill for its optional model.
     - For Warp only, `src/pill/warp.rs` and `warp.m` keep the focused prompt from the physical Dictation hold. The pill can deliver one single-line transcript after collecting audio. The shell sends no paste or Return and cannot read back the edit. Core handles the Dictation clipboard backup. See `2026-12-11_the-pill-sees-the-window-when-you-ask.md`.
     - The pill uses `pill_cancel_key` to register the chosen Cancel shortcut while work, a result, or an error is visible. The default is Escape. A ticket prevents a delayed key press from cancelling a later request.
     - The Mac shortcut recorder in `src/pill/audio.rs` and `src/pill/microphone.m` uses AVFoundation while another app keeps focus. Only the pill can start it during a physical hold. Release gates the input immediately. During a hold, retry a stopped or stalled engine on the same input after 200, 400 and 800 ms. Mark any gap after live audio as review-only. Never insert or execute an interrupted transcript. The page can collect the in-memory audio once, even if its ready indicator was late. At ten minutes recover the transcript locally without submitting or inserting it.
     - Settings uses `pill_settings` (Mac main window only) for the same "Show Uuli over my apps" switch as the menu and the Ask Uuli, Dictation and Cancel shortcuts. A focused Settings recorder can capture an existing binding for up to 30 seconds without activating it. Ask Uuli and Dictation send press and release events. Dev defaults to Command Down for Ask Uuli and Command Up for Dictation until customized. Ask Uuli uses the stage for freehand marks. `pill_open` restores the main window in place. `pill_chat` opens a specific chat. The screen helper can hold the original editor for dictation or the fields for a form preview until a second JSON line arrives. The menu bar item and Control Option U open the pill's line. With "Show Uuli over my apps" off they open the panel.
7. Closing the main window hides it. The Dock icon and the menu bar item
   (Open Uuli, Quit Uuli) bring it back. Uuli keeps running in the menu bar
   because its MCP server must answer the owner's AI while the window is
   closed.
   - The menu (`src/menu.rs`), top to bottom: up to three lines of the
     menu bar's brief, counted from Home's order, "Ask Uuli about this app", on the Mac "Show Uuli over my apps" (the pill), "Open Uuli", "Open Uuli when I
     log in", "Quit Uuli". Clicking a brief line opens Uuli.
   - Once the core first answers, a thread asks `GET /api/menu` every 60
     seconds and rebuilds the menu only when the lines or the login item
     changed. The core cleans the lines; the shell keeps at most three,
     trimmed, with empty ones dropped. When the core does not answer, the
     menu shows no lines. Any status but 200 is logged.
   - On the Mac the same thread then asks `GET /api/notify` (`notice` in
     `src/menu.rs`), but only while the main window is not focused, so a
     notice is never used up where the user could see it. The reply is
     `{title, body, silent}` or `null`; `body` is a string or `null`. The shell
     posts what it gets as a notification with no sound, whatever `silent`
     says, and logs a refused or broken reply or a refused post without the
     notice's words. Posting opens, focuses and plays nothing. The core keeps
     the switch (on until the user turns it off) and the daily cap
     (`docs/decisions/2026-11-27_mac-notifications-are-silent-and-only-for-a-promise-due-soon.md`).
   - "Open Uuli when I log in" is macOS's own login item for Uuli.app
     (`SMAppService.mainAppService`, register and unregister), turned on once
     at the installed app's first launch (`login-item-set` in Uuli's data
     folder marks it, so a later Off stays off). Uuli writes no LaunchAgent plist. The menu reads the
     state from macOS at each refresh, so a change made in System Settings
     shows within a minute.
   - The item is checked when on. When macOS waits for the user's approval
     it reads "(allow it in System Settings, Login Items)" and stays checked,
     so a click turns it off; Uuli never opens System Settings. Outside
     Uuli.app, as in `npm run shell`, it reads "(in the installed app)" and
     is disabled. Windows and Linux instead offer an opt-in switch under Settings, Overview. See `src/lifecycle.rs` for the current-user login entry, the Linux close choice and the local quit shortcut. Dev never registers at login.
8. Keeps the server's own origin in the main window and the panel. Other origins, `mailto:`,
   `tel:`, every `target="_blank"` and `window.open` go to the default
   browser, through the `open` crate (`/usr/bin/open` on the Mac,
   `ShellExecuteExW` on Windows), from Rust only, so the page gets no new
   command.
9. `UULI_SERVER_URL`, when set, skips Node and opens that URL. That is
   `npm run shell`, against `vite dev` on `http://127.0.0.1:4600`. The key is
   then `UULI_KEY`, which `scripts/shell.ts` reads from the dev core's
   `sign-in-key` file in its data folder; without it the window shows the
   core's refusal page.
10. The Mac main window supports dragging, maximizing and restoring
    (`src-tauri/capabilities/drag.json`). The pill's page and the stage get the pill's
    commands (step 6). On Windows the panel also gets
    the shell's one command, `paste_draft` (`src-tauri/capabilities/panel-paste.json`,
    the panel window only, and only on the core's `/panel` page; any port, since the
    core's is 4600 or `UULI_PORT`). `build.rs` names it, so Tauri refuses it to any
    window no capability grants it to; `permissions/autogenerated/` is what
    that writes.

The main window: `TitleBarStyle::Overlay`, a
hidden title, the window buttons centred by an empty compact `NSToolbar` outside full screen,
an instant zoom (`src/window_controls.rs`), background `#12161f`, 1280 by 820,
minimum 860 by 620. The page draws its own title bar under the buttons.
On Windows the window uses the system's title bar at the same sizes and colour.

The top 40 px of the Mac main window support dragging. Double-clicking there
or on a page heading maximizes the window on the current desktop. A second
double-click restores its previous size. Controls handle their own clicks.
`apps/core/src/lib/shell/title-bar.ts` handles the gestures. The `drag` capability
grants dragging and toggling maximization to the Mac `main`
window on `http://127.0.0.1:*` (dev on 4600 and the app on its port).

## The contract with the server

- Entry: `node --disable-sigusr1 <resources>/server/apps/core/build/index.js`, cwd
  `<resources>/server/apps/core`. Node: `Contents/MacOS/node` (Windows:
  `node.exe` beside `uuli.exe`). A debug build falls back to
  `src-tauri/binaries/node-<target triple>[.exe]` and `stage/`.
  `--disable-sigusr1`: no other program can open Node's inspector and use
  Uuli's permissions.
- Stdin: the first line is this launch's key, 64 hex characters. The core
  waits up to 10 seconds for it and refuses every request without it. Never
  an environment variable: `ps -E` shows those to any program of this user.
- Environment (`clean_env` in `src/server.rs`): on the Mac Node starts from an
  empty one and keeps only `HOME`, `USER`, `LOGNAME`, `SHELL`, `TMPDIR`,
  `LANG`, `LC_*`, `TZ`, `__CF_USER_TEXT_ENCODING`, the proxy variables
  (`HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY`, `ALL_PROXY`, and lowercase), the
  `XDG_*` folders, and the variables below. On Windows it keeps the shell's
  environment less every `NODE_*` variable. Nothing that loads code into Node
  (`NODE_OPTIONS`, `NODE_PATH`, `DYLD_*`) reaches it. Decision:
  `docs/decisions/2026-12-10_only-the-uuli-window-opens-uuli.md`.

| Variable           | Value                                                                                                                                    |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `MallocLargeCache` | Mac only, `0` at Core launch. Core removes it before launching external tools.                                                           |
| `PORT`             | the port, 4600 unless the shell's env sets `UULI_PORT`                                                                                   |
| `UULI_PORT`        | the same                                                                                                                                 |
| `HOST`             | `127.0.0.1`                                                                                                                              |
| `ORIGIN`           | `http://127.0.0.1:<port>`                                                                                                                |
| `UULI_APP`         | `1`                                                                                                                                      |
| `UULI_HOME`        | New installed Mac profiles use `Unlocked/Data` in an encrypted image under the app folder. Existing profiles keep their original folder. |
|                    | (Windows `%APPDATA%\Uuli`; Linux `${XDG_DATA_HOME:-~/.local/share}/Uuli`)                                                                |
| `UULI_RESOURCES`   | `Contents/Resources`; models in `server/packages/models/assets`, Postgres in `server/packages/postgres/assets/<target>`                  |
| `PATH`             | the PATH from step 2                                                                                                                     |
| `BODY_SIZE_LIMIT`  | `50M`, for voice clips                                                                                                                   |
| `SHUTDOWN_TIMEOUT` | `1`, so open connections close a second after SIGTERM                                                                                    |

- Under `UULI_APP=1` the server quits on SIGTERM once its HTTP server closes,
  and when its stdin closes (`apps/core/src/hooks.server.ts`). Windows uses
  the stdin only.
- `GET /api/health` answers `{ ok: true, version }` with 200
  (`apps/core/src/routes/api/health/+server.ts`); `?memory=1` opens memory first and adds which
  engine it runs on (`postgres` or `pglite`).
- `GET /api/menu` answers `text/plain; charset=utf-8`: at most three lines
  joined by `\n`, each already cleaned and at most 60 characters (`MENU` in
  `apps/core/src/lib/keepers/views.ts`). With nothing to show it says
  "Nothing needs you right now." (`NOW_LINE.nothing`, the line Home shows),
  but only while the watcher is noting (on, not on a breather) and every read
  that fills the list that this computer can do is on; otherwise "Uuli can't
  see everything yet. Open Home to see why." (`MENU_LINE.unseen`).
- The shell asks both through `server::get`: HTTP/1.0, so the body is never
  chunked; `Host: 127.0.0.1:<port>`, or the core's Host check answers 403;
  `Cookie: uuli_key_<port>=<key>`, or the core answers 401; the reply cut at 8 KB.
- On an Apple silicon Mac the core runs its own Postgres beside itself (`@uuli/postgres`) under a
  watchdog that stops it when the core ends, however it ends; the shell starts and stops
  nothing more.

## Files

- `src-tauri/src/main.rs`. Windows, the menu bar item and its clicks, links,
  startup.
- `src-tauri/src/startup.rs`, `loading/index.html` and `loading/launch.js`. The splash reads fixed
  progress codes from the shell and core. Only this bundled window can invoke `startup_export`.
  The report uses this launch's in-memory steps, elapsed times, issue categories, exit codes,
  app and OS versions and architecture. It needs no working core and reads no logs.
- `src-tauri/src/menu.rs`. The menu bar menu, its brief lines and the login
  item.
- `src-tauri/src/server.rs`. Starting, watching, restarting, stopping Node,
  and asking it for a page.
- `src-tauri/src/server/windows.rs`. Stopping Node on Windows, the job
  object, Ctrl+C in the console.
- `src-tauri/src/env.rs`. Port, home, log path, PATH, for each platform.
- `src-tauri/src/desktop_frame.rs`. Windows and Linux restore the last main window bounds and center the splash. The Linux Dev launcher prefers XWayland for position support.
- `src-tauri/src/window_frame.rs`. The Mac main window saves its last windowed frame in app preferences. Fresh Start has its own frame. The small loading window opens at the restored centre. Standalone file pickers open over the main window within its current display.
- `src-tauri/src/window_controls.rs`. Centred window buttons, instant window resizing.
- `src-tauri/src/page_zoom.rs`. The Mac View menu changes the main window's WebKit page zoom. Command + or = zooms in, Command - zooms out and Command 0 restores actual size. Dev and installed Uuli use the same menu. The pill, stage and panel keep their own size.
- `src-tauri/src/overlay.rs`, `src-tauri/src/overlay/`. The panel: on the Mac
  in `overlay.rs`; on Windows `win32.rs` (capture, paste), `uia.rs` (UI
  Automation) and `clipboard.rs`. Its live tests take the clipboard or the
  focus and run only by name: `cargo test -- --ignored live_`, from the
  terminal you are typing in.
- `src-tauri/src/pill.rs`, `src-tauri/src/pill/`. The pill on the Mac: its state, commands and
  watcher in `pill.rs`, the twenty spots in `place.rs` (tested), AppKit in `native.rs`.
- `pill_annotate` paints bounded marks in a click-through stage. `loading/stage.js` traces each stroke on a canvas and respects Reduce Motion.
- `loading/stage.html`, `loading/stage.js`. The stage: the spots while the pill is dragged, and the
  drag that marks a region. The script is a file of its own: the pages' CSP allows no inline script.
- `src-tauri/capabilities/pill.json`, `stage.json`. The pill's and the stage's commands, Mac only.
- `helpers/screen.swift`. The screen helper (`uuli-screen`): one picture of a process's front window or of a region (`/usr/sbin/screencapture`, no sound, no shadow), the words in it with their boxes (Vision), and the picture made ready to send (boxes filled in, made smaller). Its `box` request says whether a running app has a text box with the typing focus and, when none has, gives it to the lowest text box in the app's front window (Accessibility), before a draft is pasted. Its `windows` request lists every app with a window in a region, or the app of a process, with no picture taken; a picture's answer carries the same list, so the core can refuse an app it never pictures. One JSON request on stdin (`status`, `ask`, `windows`, `window`, `region`, `finish`, `box`), one answer on stdout. The core runs it from `Resources/server/bin/`, so macOS asks for Screen Recording for Uuli; development builds it into `~/Library/Caches/Uuli/helpers` and macOS asks for the terminal (`docs/decisions/2026-12-11_the-pill-sees-the-window-when-you-ask.md`).
- `src-tauri/capabilities/drag.json`. The main window's one permission: dragging it.
- `src-tauri/capabilities/panel-paste.json`. The panel's one command on Windows, `paste_draft`.
- `src-tauri/capabilities/windows-appearance.json`. Only the main window can set the native title bar theme. On Windows the page restores it from the profile when it mounts.
- `src-tauri/permissions/autogenerated/`. What `build.rs` writes for `paste_draft`, with LF
  line endings; the root `.gitattributes` checks it out the same way, so a build leaves the
  tree clean.
- `src-tauri/tauri.conf.json`. The app with no sidecar or resources, so
  `cargo check` works before anything is staged. `macOSPrivateApi` (with Tauri's
  `macos-private-api` feature) lets the pill's window be see-through. Ad-hoc signed (`-`) with the hardened runtime;
  `APPLE_SIGNING_IDENTITY` overrides the identity.
- `src-tauri/tauri.bundle.conf.json`. Adds `externalBin` and maps
  `../stage/server/` to `server/`. The ad-hoc `npm run bundle` merges it, and so does
  `npm run bundle:windows`.
- `src-tauri/tauri.release.conf.json`. The Mac release's instead of `tauri.bundle.conf.json`: the
  same `server/` mapping, the app's release entitlements, and Node as a plain file
  (`bundle.macOS.files`, `MacOS/node`), not an `externalBin`, because Tauri signs every
  `externalBin` again with the app's entitlements. Keep its `resources` the same as
  `tauri.bundle.conf.json`'s.
- `src-tauri/tauri.nsis.conf.json`. The Windows installer's settings: NSIS,
  installed for this user only, so no administrator is asked, and the
  publisher Windows shows, New Altitude.
  `npm run bundle:windows` merges it after `tauri.bundle.conf.json`. Not named
  `tauri.windows.conf.json`: Tauri merges that name into every Windows build,
  `cargo check` and `npm run shell` too.
- `src-tauri/Info.plist`. The usage strings macOS shows in its prompts, the calendar's among them.
- `src-tauri/Entitlements.plist`. The ad-hoc build's, for the app and Node: JIT for V8, library
  validation off (an ad-hoc signature has no team, so Node could load no native module with it on),
  audio input, Apple Events,
  calendars. No App Sandbox.
- `src-tauri/Entitlements.release.plist`. The release app's: audio input, calendars,
  Apple Events. No JIT, library validation on.
- `src-tauri/Entitlements.node.plist`. The release Node's: `allow-jit` only.
- `src-tauri/Entitlements.calendar.plist`. The release calendar helper's: calendars only.
- `helpers/calendar.swift`. The calendar helper (`uuli-calendar`): EventKit, one JSON request on stdin (`status`, `ask`, `calendars`, `find`, `add`, `change`, `remove`), one answer on stdout. An add goes on the calendar named, else the default; a name no calendar has adds nothing. Never opens Calendar. The core runs it from `Resources/server/bin/` for a change the user asked for, so macOS asks for Uuli (`docs/decisions/2026-12-08_uuli-changes-your-calendar-when-you-ask.md`).
- `helpers/read-scan.swift`. The scan reader (`uuli-read-scan`): macOS's text recognition (Vision, accurate mode) on a scanned PDF page or a photo of paper, offline. One JSON request on stdin (`path`, `pages`, `maxPages`, `seconds`, `languages`), the words of each page on stdout. Never opens an app. The core runs it from `Resources/server/bin/`; development builds it once into `~/Library/Caches/Uuli/helpers` (`docs/decisions/2026-12-08_uuli-reads-scans-on-the-mac.md`).
- `scripts/stage.ts`. Builds the core, then lays out `stage/server/`: the
  core build, the production dependency tree copied from the repo's
  `node_modules` (no network), the `@uuli/*` packages as JavaScript in
  `node_modules/@uuli/`, `packages/models/assets` when it exists, and `packages/postgres/assets/<target>`
  when Postgres has been built (`npm run build-postgres -w @uuli/postgres`; without it the app keeps memory in PGlite). On the Mac it compiles `helpers/calendar.swift` to `server/bin/uuli-calendar` and `helpers/read-scan.swift` to `server/bin/uuli-read-scan` and `helpers/screen.swift` to `server/bin/uuli-screen` with `swiftc` (each skipped, with a line, when there is no `swiftc`). Leaves
  out `onnxruntime-web` (transformers' Node build never loads it) and every
  onnxruntime-node library but this platform's (darwin arm64, win32 x64 or win32 arm64). Copies this Node 24 to `src-tauri/binaries/node-<triple>`
  (`node-aarch64-apple-darwin`, `node-x86_64-pc-windows-msvc.exe`, `node-aarch64-pc-windows-msvc.exe`). `--smoke`
  starts the stage on 4690 as the app does (the key on stdin, `--disable-sigusr1`), checks health with the key and a 401 without it, checks that memory opens on Postgres when it was staged
  (PGlite when not), checks that it quits on SIGTERM (Windows: on its stdin closing), and that its
  Postgres stopped with it. `--no-build` reuses
  `apps/core/build`. Mac and Linux use `--runtime-packs` to keep the target speech program and approved voice. Only Mac generates setup clips, which Windows also uses. Linux keeps the CPU runtime. All three download default dictation into the profile after search. See `docs/decisions/2026-12-30_default-dictation-and-linux-use-runtime-downloads.md`.
- `scripts/sign.ts`. `npm run bundle` after the stage: builds Uuli.app, signed for release when
  `APPLE_SIGNING_IDENTITY` is set, and checks the signatures (Signing a release, below). Finds
  Mach-O files by their first bytes. `--verify` checks the built app only; `--sign <dir>` signs
  every Mach-O file under a folder and stops. For the release workflow's separate jobs: `--compile`
  compiles the shell and bundles nothing; `--bundle` signs if asked, bundles the compiled shell and
  checks the signatures without running the app's Node; `--verify <app> --expect notarized|adhoc`
  checks any Uuli.app, the Node run included. Tests in `test/sign.test.ts`.
- `helpers/preview-inspect.swift` builds as `server/bin/uuli-preview-inspect` for offscreen WebKit capture. See `docs/decisions/2026-12-22_managed-preview-visual-inspection.md`.
- `scripts/check-bundle.ts`. What a release must not carry, checked before anything is signed:
  `--server <stage>` or `--app <Uuli.app> [--version x.y.z]`. It fails on a voice, audio or
  `.safetensors` file missing from the approved voice hashes or the fixed setup clip inventory,
  models not fetched by `fetch-shipping`, a `.env` file, a key or certificate, a database's data, a
  `.git` folder, a link out of the bundle, or a missing piece
  (`docs/decisions/2026-12-12_a-release-fetches-only-the-models-it-names.md`). Tests in
  `test/check-bundle.test.ts`.
- `scripts/handoff.ts`. Carries the build job's stage, Node and compiled shell to the signing job in
  one tar: `pack <out.tar>` prints its SHA-256; `unpack <in.tar> <sha256>` refuses another tar or one
  with any other path (`docs/decisions/2026-12-12_a-release-is-built-and-signed-in-separate-jobs.md`).
  Tests in `test/handoff.test.ts`.
- `scripts/shell.ts`. `npm run shell`: sets `UULI_SERVER_URL` when unset,
  reads the dev core's key from `sign-in-key` in its data folder (`UULI_HOME`,
  else `Uuli (dev)`) into `UULI_KEY`, and runs `tauri dev`, on the Mac and on
  Windows alike. Start the core first; after the core restarts, start the
  shell again.
- `icon-src/`. The brand kit's sources: `app-icon.svg` (the app icon: the tile on Apple's grid,
  824 of 1024 with a clear margin like every Mac icon, and the kit's mark at 90% about its
  centre) and `tray.svg` (the menu bar mark, 27 by 15).
  `src-tauri/icons/` is rendered from `app-icon.svg` with `rsvg-convert`, the same path at
  every size, never redrawn: `icon.icns` (by `iconutil`), its PNGs, and `icon.ico` packed from
  them (16, 32, 48, 64, 128, 256; Windows builds need it). `tray.png` and `tray@2x.png` are the kit's menu bar
  templates with clear rows added to 18 points high, the height the tray draws every picture
  at, so the mark stays 27 by 15. `tray_image` in `main.rs` loads the one for the main display
  as a template on the Mac (the system colours it for a light or dark bar) and the app icon
  elsewhere. The menu bar mark is still: see
  `docs/decisions/2026-12-05_the-uuli-mark-moves-only-where-it-means-something.md`.
- `loading/`. The window shown while the core starts: the kit's draw-in (`uuli-drawin.svg`), or
  the still mark (`uuli-mark.svg`) for reduced motion.
- `stage/`, `src-tauri/binaries/`, `src-tauri/target/`, `src-tauri/gen/` are
  gitignored. `stage/` must hold no folder symlinks; the bundler skips them.

## Commands

Run from the repo root.

```sh
npm run shell -w @uuli/desktop        # the window on vite dev at 127.0.0.1:4600 (start the core first)
npm run stage -w @uuli/desktop        # stage the server and smoke-test it
npm run bundle -w @uuli/desktop       # stage, then build Uuli.app and check it (Mac only); signed for release with APPLE_SIGNING_IDENTITY
npm run verify -w @uuli/desktop       # check the built Uuli.app's signatures again
npm run bundle:windows -w @uuli/desktop  # stage, then build the Windows installer (Windows only)
npm run test:windows-ui -w @uuli/desktop -- --screenshots  # check the installed desktop with fictional data
npm run lint -w @uuli/desktop         # clippy -D warnings, cargo fmt --check
npm run check-types -w @uuli/desktop  # cargo check
npm test -w @uuli/desktop             # cargo test (the menu lines, the server reply, the key, Node's environment) and the scripts' tests; root npm test runs it too
```

The app lands in `src-tauri/target/aarch64-apple-darwin/release/bundle/macos/Uuli.app`.
To run it beside the dev server, give it another port:

```sh
UULI_PORT=4610 apps/desktop/src-tauri/target/aarch64-apple-darwin/release/bundle/macos/Uuli.app/Contents/MacOS/uuli
```

`shell` and `bundle` are not named `dev` and `build`, so the root
`npm run dev` and `npm run build` never start a Rust build or a window.

Without `APPLE_SIGNING_IDENTITY`, `npm run bundle` builds the ad-hoc app for this Mac, as it always
has: Tauri signs the app and Node with `Entitlements.plist`, and the stage is not signed again. It
then checks the app with `codesign --verify --deep --strict` and runs the bundled Node over every
native module. Gatekeeper refuses an ad-hoc app on any other Mac.

The Windows installer lands in
`src-tauri/target/<triple>/release/bundle/nsis/Uuli_<version>_<arch>-setup.exe`, with `x86_64-pc-windows-msvc` for x64 and `aarch64-pc-windows-msvc` for arm64.
It is unsigned and SmartScreen can warn before it runs. It installs into
`%LOCALAPPDATA%\Uuli` (`uuli.exe`, `node.exe`, `server\`) and adds a Start menu
entry and an Add or Remove Programs entry; the uninstaller removes them. A
silent install to a folder of your choice is
`Uuli_<version>_x64-setup.exe /S /D=<folder>` (`/D` last, unquoted), and a
silent uninstall `<folder>\uninstall.exe /S`. A silent uninstall leaves the install location in
`HKCU\Software\New Altitude\Uuli`; ticking "Delete the application data" in the
uninstaller removes it. The data (`%APPDATA%\Uuli`) and logs stay either way.
Run it with `UULI_PORT=4610` beside the dev server; while the dev shell holds
Control Alt U it runs without the shortcut and logs that. Without `UULI_PORT` it
brings the running Uuli's window forward and quits (What the shell does, step 1).

To run the shell on the stage without the installer, as the app
would, stage with `npm run stage -w @uuli/desktop`, then build and run a debug
shell with `UULI_SERVER_URL` unset (`cargo build --manifest-path
apps/desktop/src-tauri/Cargo.toml`, then
`apps/desktop/src-tauri/target/debug/uuli.exe`). Give it `UULI_PORT=4610` to
run it beside the dev server.

## Finder installer and draft releases

Each installer draft includes a checksummed model inventory tied to its source commit. The workflow (`.github/workflows/mac-draft.yml`) has a job to build, a job to sign and a job to verify. The build job holds no signing secret, and the signing job runs nothing the build made (`docs/decisions/2026-12-12_a-release-is-built-and-signed-in-separate-jobs.md`).

`installer/layout.py` sets the Finder window and the positions of the app and Applications shortcut. `installer/background.svg` supplies its artwork at two scales. `scripts/dmg.sh` packages the verified app, signs and notarizes the image when configured, and mounts the result for verification. `scripts/import-release-certificate.sh` imports the release identity on the hosted runner. The workflow, credentials and manual publishing steps are in [Mac releases](../../docs/mac-releases.md).

## Desktop updates

The installed shell checks the public GitHub feed in the background through `src-tauri/src/update.rs`. The main window and Settings share one offer. The shell owns release timing, installer URLs and signatures. Download and Install are separate exact-version choices. Installation requires two idle checks. See `docs/decisions/2026-12-12_mac-updates-wait-for-you.md`.

Debug builds and copies on the disk image skip it. The Mac draft job runs `scripts/mac-update.mjs` with the release environment's `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` after Apple notarization. The matching public key is in `tauri.conf.json`. Keep the same key across releases. An older copy without this updater needs one manual upgrade.

For combined drafts, the release environment also signs both Windows installers and all four Linux packages with the same updater key. The upload job runs `scripts/desktop-update.mjs verify` to rebuild the feed after checking each signature against its full filename, version and package bytes. Windows uses NSIS. Linux selects the installed Tauri package type and supplies a sealed file to the system authorization dialog. See [desktop drafts](../../docs/desktop-drafts.md).

Before publishing, check the tag matches the version in `latest.json` prefixed with v, and the archive, signature, DMG and checksums are all present. An unpublished draft or private repository cannot serve the anonymous feed. Test a higher version on a disposable Mac profile, including Open Uuli, restart, version, saved data and AI connections.

## Signing a release

A release is signed with a Developer ID, then notarized and stapled
(`docs/decisions/2026-12-10_uuli-is-signed-and-notarized-for-release.md`). `scripts/sign.ts` signs
every Mach-O file in the stage (hardened runtime, secure timestamp, deepest first) and Node with
`Entitlements.node.plist`, then runs Tauri with `tauri.release.conf.json`. Tauri signs the app with
`Entitlements.release.plist`, notarizes it and staples the ticket. `sign.ts` then checks the app:
codesign's strict check, the hardened runtime and the app's team on every Mach-O file, no library
validation off anywhere, the bundled Node over every native module, Gatekeeper and the staple.

The release workflow reads credentials from the protected GitHub environment described in [Mac releases](../../docs/mac-releases.md). To run the build locally, set these variables:

| Variable                 | What it is                                                                                            |
| ------------------------ | ----------------------------------------------------------------------------------------------------- |
| `APPLE_SIGNING_IDENTITY` | New Altitude's full Developer ID Application identity from `security find-identity -v -p codesigning` |
| `APPLE_TEAM_ID`          | The organization's ten-character team ID                                                              |
| `APPLE_API_KEY`          | The App Store Connect team key ID. The workflow reads it from the GitHub secret `APPLE_API_KEY_ID`.   |
| `APPLE_API_ISSUER`       | The team's issuer ID                                                                                  |
| `APPLE_API_KEY_PATH`     | Path to the downloaded .p8 private key                                                                |

Steps, on an Apple silicon Mac:

1. Install the Developer ID Application certificate and its private key in the login keychain
   (Xcode, Settings, Accounts, Manage Certificates; or open the `.p12` in Keychain Access).
2. Find the identity: `security find-identity -v -p codesigning`. You should see a line with
   `"Developer ID Application: ..."`.
3. Set it: `export APPLE_SIGNING_IDENTITY="Developer ID Application: <name> (<team id>)"`.
4. Set `APPLE_API_KEY` to the key ID and `APPLE_API_ISSUER` to the issuer ID from App Store Connect.
5. Set `APPLE_TEAM_ID` to the Developer ID team.
6. Set `APPLE_API_KEY_PATH` to the private key's path and export these variables.
7. Fetch the models and build Postgres if this checkout has not (Commands in the root `CLAUDE.md`).
   Without them the app ships without bundled models and keeps memory in PGlite.
8. Build: `npm run bundle -w @uuli/desktop`. It stages, signs, bundles, waits for Apple's
   notarization (a few minutes) and staples. It ends with
   `Verify: notarized, stapled and accepted by Gatekeeper.`
9. Check Gatekeeper yourself:
   `spctl --assess --type execute --verbose=4 apps/desktop/src-tauri/target/aarch64-apple-darwin/release/bundle/macos/Uuli.app`.
   You should see `accepted` and `source=Notarized Developer ID`.
10. Check the staple: `xcrun stapler validate <the same Uuli.app>`. You should see
    `The validate action worked!`
11. Zip it for sending, keeping the signature:
    `ditto -c -k --keepParent <the same Uuli.app> Uuli.zip`.

To try the release layout on this Mac without a Developer ID, build with
`APPLE_SIGNING_IDENTITY=-`: every file is signed ad hoc with the release entitlements, and each
program also gets `disable-library-validation`, since ad-hoc libraries have no team. Tauri does not
notarize it.

## Logs

- `~/Library/Logs/Uuli/core.log` (Windows: `%LOCALAPPDATA%\Uuli\Logs\core.log`):
  Fixed core diagnostic categories and the shell's own lifecycle lines.
- The shell enables local history with `UULI_DIAGNOSTICS=1` and provides the app version, system version and restart count. Panic markers hold only offsets in this binary. The core consumes them at next launch. The staging check runs under a disposable home.
- `scripts/symbols.ts` collects private maps and matching dSYM and looks up generated locations. See `docs/mac-releases.md` for symbol retention.
- The shell also prints fixed categories to stderr.

## Pinned versions

`@tauri-apps/cli` 2.12.4, `tauri` 2.12.5, `tauri-build` 2.7.4,
`tauri-plugin-dialog` 2.8.4, `tauri-plugin-global-shortcut` 2.4.1,
`tauri-plugin-notification` =2.8.1, on Linux `webkit2gtk` 2.0.2 (MIT),
`open` 5.4.5, `getrandom` 0.3.4 (the key; MIT or Apache-2.0); on the Mac and Linux `libc` 0.2.191; on the Mac
`objc2` 0.6.5 (also the pill's panel), `objc2-app-kit`, `objc2-foundation` and `objc2-service-management`
0.3.2; on Windows `windows-sys` 0.61.2, `windows` 0.62.2 (UI Automation; MIT or
Apache-2.0), `serde_json` 1.0.154 and `tauri-plugin-single-instance` 2.5.5
(Apache-2.0 or MIT).
