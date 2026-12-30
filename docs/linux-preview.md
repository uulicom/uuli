# Uuli on Linux

This is a local preview for ARM64 and x86-64 Linux desktops with glibc and WebKitGTK 4.1. The [preview decision](decisions/2026-12-22_linux-desktop-preview.md) leaves the [release policy](decisions/2026-12-10_uuli-launches-mac-only.md) in place. It has no signing key, public release feed or automatic updater. Use a test user for experiments.

## Install and launch

For [desktop drafts](desktop-drafts.md), use the downloaded filenames including the run numbers. Use `uname -m` to identify the machine, then choose one package.

| CPU                                         | Fedora                      | Ubuntu or Debian        |
| ------------------------------------------- | --------------------------- | ----------------------- |
| Apple Silicon VM or other ARM64 (`aarch64`) | `Uuli-0.0.16-1.aarch64.rpm` | `Uuli_0.0.16_arm64.deb` |
| Intel or AMD (`x86_64`)                     | `Uuli-0.0.16-1.x86_64.rpm`  | `Uuli_0.0.16_amd64.deb` |

Check the SHA-256 digest against your trusted build. For example, in a folder with the checksum list and a single package, run `sha256sum --check --ignore-missing SHA256SUMS` and confirm that exact package appears with `OK`. Install with the distro's package manager so it can resolve dependencies. For an ARM64 Fedora VM use `sudo dnf install ./Uuli-0.0.16-1.aarch64.rpm`. For ARM64 Ubuntu use `sudo apt install ./Uuli_0.0.16_arm64.deb`. For x86-64 use the corresponding filename above. Do not turn off system signature policies. A machine requiring signed local packages will need a signed build.

First setup and upgrades from fully bundled builds need a connection. Uuli downloads the selected search pack (85 MB for multilingual or 52 MB for English) from models.uuli.com into the profile's models folder. The system tar extracts verified archives. Voice and reactions download on demand. If you use default dictation, Parakeet V2 (661 MB) downloads in the background after search from Hugging Face with models.uuli.com as a fallback. Check progress or retry in dictation settings. The files stay in your profile for offline use across updates.

Launch **Uuli** from Applications or run `uuli` as the logged-in desktop user. No separate Node, Rust, database or model service is needed for Private mode. A second launch brings the existing window forward. The first time you close the Linux window, choose **Keep running** to minimize or **Quit Uuli** to exit. Cancel leaves the choice open. You can change this later in **Settings → Overview**. On both GNOME and desktops with a tray, check that Alt+Tab brings the minimized app back and Ctrl+Q in Uuli quits. Verify day notes continue only when enabled.

In an installed package, try **Settings → Overview → Open Uuli when I log in**. Confirm that cancelling leaves it off. Approve, sign in again and verify Uuli opens once. Turn the switch off to remove the startup entry. Daily Dev keeps its own close preference and cannot add an entry.

By default the profile is in `~/.local/share/Uuli` and logs are in `~/.local/state/Uuli`. Uuli honors `XDG_DATA_HOME`, `XDG_STATE_HOME` and the user's XDG folder names. Use a working Secret Service keyring for saved keys and connected agents. Uuli leaves keys unavailable if the keyring cannot serve them. There is no plaintext fallback. Treat the profile, logs and any exported diagnostics as private. Use disk encryption for the machine.

The Ubuntu ARM64 preview uses WebKit’s alternate graphics buffer path on Wayland with WebKitGTK 2.48.3. In testing, the default renderer repeatedly exited during the visual reveal on that system. The desktop respects an explicit `WEBKIT_DISABLE_DMABUF_RENDERER` setting. For older Uuli builds on the affected system, use `WEBKIT_DISABLE_DMABUF_RENDERER=1 uuli` for that launch.

Under x86-64 emulation on an Apple Silicon host, Debian 12 with WebKitGTK 2.50.6 sometimes restarted the renderer during the visual reveal. The repeated trials with compositing off completed that scene. Uuli now uses this fallback only on x86-64 X11 desktops running that specific WebKitGTK version without a `/dev/dri` directory. Uuli respects an explicit `WEBKIT_DISABLE_COMPOSITING_MODE` setting. For a beta smoke test, check the same x86-64 package on a native desktop with graphics acceleration. Record the GPU, driver, display server and WebKitGTK version.

On a small or scaled desktop, test first launch and setup at 800 by 600, 1024 by 768 and a laptop resolution. The initial Linux window accounts for the monitor scale and frame. A small desktop should start maximized with the Continue and Save controls in reach.

On a desktop that routes ALSA through [PipeWire](https://docs.pipewire.org/page_man_pipewire_1.html), a missing audio service could freeze setup. When both desktop audio sockets are absent, Uuli skips narration, offers **Read it** and lowers the [GStreamer rank](https://gstreamer.freedesktop.org/releases/1.18/) of the ALSA fallback for this launch. A guest without sound hardware, an audio service or a configured ALSA route also starts in reading mode. Uuli respects explicit audio routes. Reopen Uuli in a working audio session to hear the reveal. To check both cases, use a separate test session with no audio service and another with a virtual speaker. Leave the regular desktop services running.

If the Linux web process exits unexpectedly, Uuli shows **Restoring Uuli…** while it reopens the local window. Wait for the app to reload. When a reveal was interrupted, select **Continue reading**. A second exit within a minute asks whether to reload or quit. Unsaved text can be lost. Check the conversation before retrying any request. Test this with a disposable profile only. Complete a chat with a local test responder, end only that test window’s WebKit web process and check that the saved conversation remains with no second request. Repeat within a minute to check the dialog.

To remove the program, quit it and use `sudo dnf remove uuli` or `sudo apt remove uuli`. Package removal leaves the user profile and keyring alone. Disconnect any agents you linked before removal. Retain the profile if you intend to reinstall.

## Connect an AI

Private mode needs no login. Home and **Ctrl+K** search local content without opening a chat. Balanced connects an AI for chats and builds the reveal locally. Fully connected can send selected context to the chosen provider and ask it to write the reveal. Choose the mode and review the sources before scanning.

Install a client from the provider and sign in from the Linux session. Uuli checks the current PATH, `~/.local/bin` and the usual install folders. Close and reopen Uuli if the client was installed while it was running. For a short first run, select **Balanced** and **Continue with Balanced**, then **Choose** on the intended profile. Uuli checks the login and shows a summary of the proposed scan. At the smallest window size, verify that the logo stays above **Check all** as the summary appears. Leave the optional checkbox off to chat without adding Uuli to the provider. Choose **Customize what Uuli touches**, open **Basic sources** and leave just **This computer** for a minimal scan. Review the choices before selecting **Save & Go**.

To give other apps a way to ask Uuli for context, use **Connect your AI** in Settings. During setup you can also opt in before pressing **Connect** or **Connect all**. This registers the selected clients and needs an unlocked desktop keyring. Review profile access in Settings. Changing the checkbox only controls the next action. It never removes an existing connection.

| Client                                                        | Terminal sign-in    | Linux preview                                                                                                                                                    |
| ------------------------------------------------------------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Codex](https://developers.openai.com/codex/cli/)             | `codex login`       | Chat through Codex App Server.                                                                                                                                   |
| [Claude Code](https://code.claude.com/docs/en/setup)          | `claude auth login` | Chat through the Claude Agent SDK and a Secret Service helper for the Uuli connection.                                                                           |
| [Antigravity](https://antigravity.google/docs/cli/reference/) | `agy login`         | Uses the command line in sandboxed print mode.                                                                                                                   |
| [Grok Build](https://docs.grok.com/build/features/sandbox)    | `grok login`        | Requires 1.0.77 or newer. Uuli requests a strict sandbox and a limited tool list. Linux needs Landlock and bubblewrap support. Keep these restrictions in place. |

No client is installed or signed in by the package. Existing local Ollama and LM Studio endpoints can also be detected. In small virtual machines, prefer a local reveal and a signed-in client for chat. Keep agent setup, tools and provider accounts separate from automated tests.

To change profiles after setup, go to **Settings → AI providers**. If Private mode is on, select **Leave Private mode**. In **Uuli answers with**, select a signed-in profile. This chooses the default. The separate **Connect your AI** section configures optional access from the external app over MCP. Check its profile permissions before sharing any text.

In **Agents**, pick Mira and check the profile next to the message box. A saved chat can still refer to an earlier profile after you change the default. If the old profile is unavailable, the composer names the default you can use instead. Review the name before selecting **Use** or choose another connected profile from **AI profile**. Your draft stays in the chat. If a reply already failed, select the replacement beside that reply and press **Try again** separately. For a sign-in error, check the same Linux account and retry. Uuli checks [Codex account status](https://developers.openai.com/codex/app-server) before submitting a turn. A client on PATH alone does not guarantee a working login.

When **Full text** is off, the provider can answer the message you send, but it cannot see earlier messages, agent instructions or the full text of memories. Use **Review access** to inspect the mode and the chosen profile's permission before deciding whether to share more. This applies to Mira too. For a repeatable two-turn check with full text enabled, ask Mira to name a fictional plum festival, then to keep the exact name except for changing the fruit to pear.

## A small acceptance test

In a disposable login, put an invented Markdown note and a CSV in the user's Documents folder. Add a second sample note or a recent project in VS Code. Avoid a real inbox, private documents, a cloud AI or a signed-in browser.

1. Choose **Private**, **Continue with Private**, then **Customize what Uuli touches**. Review basic sources and folders. Enable Document text for the sample note. Leave day notes off unless testing the watcher. Unavailable sources should be clearly marked.
2. Select **Save & Go**. Play the spoken reveal and check the numbers against the sample data. Try **Read it** on a second run. The local fallback works without an AI. The number of installed apps varies by desktop. Recent projects and installed apps do not establish launch frequency.
3. Press **Ctrl+K** and search for the sample by name. Check the match. Add a task, start it, mark it done and check persistence after reopening the app.
4. With **Note my day** on, edit the sample and create a second file. Keep Uuli open for a full two-minute sweep. Check **Your day** and expand the hour. Try the pause control. With titles off, changing foreground apps must not supply titles.
5. In a disposable browser profile, first try **Sites you visit** under **Basic sources**, then **Page titles, URLs and searches**. The first choice alone can reveal domains and activity, including Chromium bookmarks. Turn off **Sites you visit** to skip browser history entirely. Open an ordinary test page. Check what changes in search and on the day page. Revoke access and check that live history stops. A rule or permission change need not erase earlier local records.
6. Optionally sign in to an approved AI client and use **Balanced**. Verify a streamed chat, search for the answer and review what left the computer in Settings. In a chat with microphone support, accept the prompt, press again to dictate, and inspect the draft before sending. Test denial and disconnect as well.
7. In a test folder, exercise opening, showing a file, and a reviewed move to Trash. Undo. Create a different file at the old path before a second restore and check that it refuses to overwrite the new file.
8. In the chat, open **Bring in an agent**. Select a guest by mouse or keyboard. With full text off, the warning should leave the question in the box. Send to the main agent or review the setting. Verify the recipient in the chat header and reply.
9. Repeat at 860 × 620 and at a larger size. Check the setup actions and the calendar under **Tasks → Add task**. Select a name in **Memory**, zoom in and press **Fit**. Check that the whole map returns in one step. Exercise both a dark and a light theme.
10. Leave only **This computer** selected. Confirm the day view points to Sources. Enable installed apps, turn on day notes, then pause and resume. Revoke app access before the next sweep. Uuli should drop the unsaved interval. If you revoke only browser details, the app duration can remain but Uuli should drop any pending browser title.
11. Leave **Your day** open. Use an editor for 45 seconds, switch to Calculator, and return to Uuli. Wait up to two 20-second checks. Verify the hour updates without navigating away. Click an app to see each recorded stretch and check a short visit reads `<1 min`. Try Discard, then Undo. Test an existing date tab while new activity arrives.
12. In an isolated login, test the same page with site access only and then with page details too. Confirm an allowed non-English title displays correctly. Pause, edit another file and visit another page. Resume and check the next sweep excludes the break. Disable app and site access and make sure a new change to a selected file is still shown.
13. On GNOME, use an app for a minute, then leave the keyboard and pointer still for at least five minutes and one more 20-second check. Only the minute in use should count when the idle monitor reports the gap. An app left untouched for the entire interval should add no time. A desktop without a usable idle monitor cannot make that adjustment.
14. With **Balanced** and full text off, open a task’s **Work** tab. File attachments are still available. Check **Review access** for AI drafts. When testing with an approved profile and full text, confirm a failed draft keeps your instructions. Retry and open the attachment. Use **Back to task** to return to **Work**. When following **Review access**, check that **Back to Uuli** also returns to the task.
15. In the disposable login, save one fictional preference. Export twice with a temporary passphrase. Check for two distinct files without overwriting the first. Restore the first file into a new profile, repeat the import and check for just one copy of the preference.
16. For AI activity in **Your day**, choose **AI agents** and enable day notes. Leave prompt text off. Work in two sample Claude Code projects in the same hour. Allow two minutes. Expand the row to see each project and time. Remove one entry and use Undo. The day reader uses the last change time of project logs and keeps one entry per active project per hour. A general scan can also count Codex and Grok Build sessions. Sending a chat through an AI provider does not guarantee a day entry.

## Files and project work

- On first launch and on restart, check that the progress window stays visible while the app loads and gives way directly to the first screen. The desktop allows up to 12 seconds for the main page to load and another 12 seconds for WebKit to paint it at the final window size. The progress indicator clears as soon as the page is ready.
- In **Ctrl+K**, enter a filename and press Enter both during the search and with no match. Neither should start a chat. Try the same with a matching filename and check that the file opens. Ask a direct question with a configured test provider, then check the explicit Ask Uuli action with the arrow keys.
- With a broken SVG loader, GTK can abort while drawing a native print control. The [WebKit print signal](https://webkitgtk.org/reference/webkit2gtk/stable/signal.WebView.print.html) lets Uuli check the loader first. If the check fails, Uuli leaves the draft open and suggests copying it to another app to print. Systems without an SVG loader can still use bitmap icons. Keep the system sandbox enabled.
- Open a saved draft with **Ctrl+K**. Try **Copy**, **Edit**, **Save changes** and **Undo edit**. Select **Print**, cancel, then choose **Print to File** and a new PDF name. Check the title, filename, last line and page breaks. Only the saved piece should appear. **Show in your file manager** selects the file when the desktop supports it. Otherwise Uuli tries to open the containing folder.
- Test a reviewed draft in a disposable folder. Verify its bytes only appear after approval. Check the preview, save, then use Undo. Linux supports PDF, modern Word, RTF, OpenDocument text and workbook output. PDF uses a known system font. Verify the actual glyphs you need. The first page is rendered through [pdftocairo](https://manpages.ubuntu.com/manpages/noble/man1/pdftocairo.1.html) or the Poppler bindings. [GdkPixbuf](https://docs.gtk.org/gdk-pixbuf/method.Pixbuf.scale_simple.html) supports image sizing and conversion with the distro's installed loaders.
- Use a small local Git repository with one commit and no personal files. Select it in Folder settings. Enable the needed read and write choices for that test folder. Run a single workflow with a short task. Inspect Activity, request a revision and finish the session. Confirm cleanup affects only the selected checkout. Verify the original project and unrelated branches.
- The installed desktop supports reviewed local file operations and [isolated worktrees](https://git-scm.com/docs/git-worktree). Git operations need `/usr/bin/git`, Python 3, [Landlock](https://docs.kernel.org/userspace-api/landlock.html) ABI 3 or later and libseccomp. If a host blocks those operations, report the failure and leave the restrictions in place. Local commits need a configured author. The preview has no general shell, test runner, elevated Auto, GitHub publish or native project server. Test remote connections separately and only with explicit account consent.

## What the desktop can report

| Source                | Linux behavior and limits                                                                                                                                                                                                                                                                                                                                                                 |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Installed apps        | Visible XDG desktop entries and categories, including common Flatpak and Snap exports. Editor recent folders from VS Code, VSCodium, Cursor and Windsurf when their local records exist. Slack workspace names from supported local state. No launch counts, inbox or workspace messages.                                                                                                 |
| Computer and tools    | Distribution, processor, memory, locale, desktop count, selected CLI tools, editor extensions, fonts, default Steam library and supported local Git and AI histories. The selected sources and file formats determine coverage.                                                                                                                                                           |
| Files                 | Names, sizes, types and dates in selected folders. Optional text from supported documents including text PDFs, Markdown, text, modern Word, RTF, OpenDocument and workbooks. No system OCR or cloud-only marker detection. Screenshot counts use the Screenshots folder, without opening image content.                                                                                   |
| Browser               | Chrome, Chromium, Edge, Brave and standard Firefox profiles including common Snap and Flatpak Firefox paths. Optional searches and titles. Reads a private SQLite copy including live journal data. Firefox prefers explicit local markers. On older schemas it excludes whole-millisecond visits that might be synced, which can also miss local visits. No promise of complete history. |
| While Uuli is open    | Supported file changes, visits and AI activity on periodic sweeps. Foreground sampling is roughly every 20 seconds with the app source and day notes on. Window titles require an additional choice. Known browser titles also require permission for sites and searches.                                                                                                                 |
| Foreground on Wayland | Query active top-level windows through the accessibility bus when the desktop and app already expose them. No enabling accessibility, screen recording, control inspection, keystroke logging or background microphone capture. XWayland's last X11 window is not a reliable answer.                                                                                                      |
| Foreground on X11     | Uses `xprop` for the active window and app identity. Rechecks identity before reading an allowed title. Missing lock state, ambiguous focus and unsupported apps can leave gaps. On GNOME, five minutes of idle time ends the stretch at the last input. This does not recover activity from before Uuli ran.                                                                             |
| Other apps            | Opt-in connections can use Uuli's existing access and disclosure checks. Messenger archives, chat notification history, native Mail and Calendar, Contacts, Photos, Apple Music, historical Screen Time, global panel shortcuts and cross-app selection or paste are unavailable. Mac-specific developer tools, sandboxed commands and the Apple vault are outside this preview.          |

### Defender

Defender reads individual signals and leaves system settings unchanged. On GNOME it checks the [screen lock and idle settings](https://help.gnome.org/admin/system-admin-guide/stable/desktop-lockscreen.html.en). It tries to read the [SELinux mode](https://docs.redhat.com/en/documentation/red_hat_enterprise_linux/8/epub/using_selinux/getting-started-with-selinux_using-selinux) and the [AppArmor module flag](https://wiki.debian.org/AppArmor/HowToUse). A module flag cannot tell which apps are confined. When present, it can show firewalld’s [service state](https://www.freedesktop.org/software/systemd/man/latest/systemctl.html) and [UFW’s startup setting](https://manpages.ubuntu.com/manpages/noble/en/man8/ufw-framework.8.html). Neither verifies live firewall rules. Missing data is marked unverified.

### Implementation references

See the [desktop entry specification](https://specifications.freedesktop.org/desktop-entry/latest/), the [AT-SPI state definitions](https://gnome.pages.gitlab.gnome.org/at-spi2-core/libatspi/enum.StateType.html), [Firefox Sync's history implementation](https://github.com/mozilla-firefox/firefox/blob/main/services/sync/modules/engines/history.sys.mjs), [Secret Service via secret-tool](https://manpages.debian.org/testing/libsecret-tools/secret-tool.1.en.html), the [home Trash format](https://specifications.freedesktop.org/trash/latest/) and [WebKitGTK media requests](https://webkitgtk.org/reference/webkit2gtk/stable/class.UserMediaPermissionRequest.html). These describe the interfaces. The acceptance tests above check what the application actually receives.

## Build from source

Use the target Linux architecture, Node 24, npm 11, a recent stable Rust toolchain, Git and a clean worktree. The builder stages its own Node executable. Use the official standalone Node build and verify its dependencies on the oldest supported distro. Older glibc, an older WebKitGTK or a different CPU can prevent launch. Test on each advertised distro.

Install the desktop runtime dependencies and native build prerequisites. Fedora needs `gcc-c++`, `make`, `pkgconf-pkg-config`, `openssl-devel`, `gtk3-devel`, `webkit2gtk4.1-devel`, `libappindicator-gtk3-devel`, `librsvg2-devel`, `patchelf`, `file` and the RPM tools. Debian needs `build-essential`, `pkg-config`, `libssl-dev`, `libgtk-3-dev`, `libwebkit2gtk-4.1-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `patchelf`, `file`, `rpm` and `cpio`. Use the normal distro runtime dependencies in `apps/desktop/src-tauri/tauri.packages.conf.json` for desktop testing. Install optional npm dependencies for this architecture.

From the repository root, with access to the private model release through GitHub CLI, run the following. Use a dedicated ignored model directory. An existing provisioned model directory with the approved runtime files can replace the two fetch steps.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run fetch-shipping -w @uuli/models
npm run fetch-voice -w @uuli/models
npm run check-types
npm run lint
npm run bundle:linux -w @uuli/desktop
```

The bundle script runs a staged server smoke test, checks the runtime marker, speech program and approved voice, rejects bundled weights and GPU providers, normalizes staged file permissions and builds [RPM](https://v2.tauri.app/distribute/rpm/) and [Debian](https://v2.tauri.app/distribute/debian/) packages. For a single format append `-- rpm` or `-- deb`. With the default Cargo target directory, look in `apps/desktop/src-tauri/target/release/bundle/{rpm,deb}`. Use `cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml` and the workspace tests before handing off a build. Exercise the packaged desktop as a normal user with an isolated home and session bus. An unpacked binary tests startup but does not test package installation.

Windows has a separate NSIS build, `npm run bundle:windows -w @uuli/desktop`, on a Windows x64 builder. That target produces the Windows setup executable. The Linux target does not build or publish Windows artifacts.

## Ask Uuli on GNOME

The Debian and RPM apps embed Window Ink. Fully connected offers **Install & enable** on
GNOME Shell 46 and 51. Installing is optional. From Settings, open Voice & desktop,
turn on window sharing and choose Install & enable. No administrator password or download
is needed for the extension. If prompted, save work, log out and sign back in. Check for
“Window Ink is ready” in the same settings. A disabled or outdated copy can be enabled
or repaired there. Global extension policy stays unchanged.

The extension runs in GNOME Shell with desktop access. On Ask, your AI can receive the
entire front window or up to six marked windows, including covered areas. Hide private
information first. Turn sharing off in Uuli, or disable Window Ink in GNOME Extensions.
The installed extension accepts only the system-installed /usr/bin/uuli. Daily Dev has
a separate extension and D-Bus endpoint. On other desktops or unsupported GNOME versions,
use Window for eligible X11 apps or choose Text only. Native Wayland windows need Window Ink.
