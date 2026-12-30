<p align="center">
  <img src="docs/uuli-readme-header.jpg" width="100%" alt="Uuli. The AI that knows you.">
</p>

# Uuli

Uuli is a personal AI workspace for **macOS, Windows and Linux**. It builds a searchable memory on your computer from the sources you choose. Find a file you worked on last week, ask what you promised a teammate, or take a project from a plan to a reviewed change.

## Install Uuli

[Download Uuli from GitHub Releases](https://github.com/uulicom/uuli/releases/latest). Choose the file for your operating system and processor.

| Desktop                                   | Intel or AMD (64-bit) | Arm64                |
| ----------------------------------------- | --------------------- | -------------------- |
| [macOS 13 or later](#macos-permissions)   | Unavailable           | Apple silicon `.dmg` |
| [Windows 11](docs/windows-preview.md)     | `x64` setup `.exe`    | `arm64` setup `.exe` |
| [Ubuntu or Debian](docs/linux-preview.md) | `amd64` DEB           | `arm64` DEB          |
| [Fedora](docs/linux-preview.md)           | `x86_64` RPM          | `aarch64` RPM        |

For Windows in Parallels on Apple silicon, choose Arm64. On Linux, install the package with your distribution’s package manager. The Linux app requires glibc and WebKitGTK 4.1.

On all desktops, allow about 85 MB for the first multilingual search download. Default dictation downloads another 661 MB in the background after search. Uuli reuses verified models across updates.

## Choose what your AI can see

Before the first scan, review which folders and sources Uuli can read. These can include documents, browser history and Git activity. You can change your choices later in Settings.

- **Private** builds a local summary and lets you search your memory without an AI login.
- **Balanced** keeps the first summary local. Ask your AI a question and choose the text to share.
- **Fully connected** lets your AI write your summary and include relevant passages in its answers. Review the [preselected sources and tools](PRIVACY.md#before-your-first-scan) before you start.

For connected chat, choose an AI profile in setup or **Settings → AI providers**. Uuli works with providers such as Claude Code, Codex, Antigravity and Grok Build, local models through Ollama or LM Studio, and compatible Agent Client Protocol (ACP) agents. Availability varies by platform.

**Using ChatGPT on Windows?** Install the Codex CLI in the same Windows account as Uuli, run `codex` in PowerShell and choose **Sign in with ChatGPT**. Choose **Check again** if available. On older builds, quit Uuli from the tray and reopen it. Uuli can’t see a copy installed only inside WSL.

## What you can do

These features reflect the current `main` branch. Check the [release notes](https://github.com/uulicom/uuli/releases) for your installed version.

- **Find something you remember.** Press **Command+K** on Mac or **Ctrl+K** on Windows and Linux to search. Explore connections in Memory, keep details private or forget them.
- **Catch up on your day.** Turn on **Note my day** to build a timeline. Review requests, promises and deadlines in Tasks. Pause collection when you need a break.
- **Work across chats.** Multi Chat shows up to six panes, depending on screen size. Keep a conversation beside its team’s progress or its file changes, then return to the saved layout later.
- **Run a team of agents.** Choose agents and review assignments before starting. Follow the team chat, see dependencies on the map, and track progress, time and token usage. Save workflows for repeat tasks.
- **Review project changes.** Start a chat in an isolated Git worktree, compare edits in a unified or side-by-side diff and choose what to commit. On Mac, run checks, open a terminal or preview a local app alongside the chat.
- **Make something you can reuse.** Draft a document, save an interactive checklist in My Artifacts or ask Organize for a folder cleanup plan. Review proposed moves and undo them if needed.
- **Ask from another app.** Open the floating panel with **Control+Option+U** on Mac or **Ctrl+Alt+U** on Windows and Linux X11. Ask for an explanation or draft a reply. You decide when to send it.
- **Bring memory into your tools.** Connect a supported profile through the Model Context Protocol (MCP) so your AI can ask Uuli for context. In **Connections**, choose which apps and tools your agents can use.

On Mac, you can also let Uuli read Apple Mail, Messages and Calendar, or explore the people in Photos. Windows can use saved chat notification previews. Defender offers system checks on Mac and Linux. See the [Windows data guide](docs/windows-data.md) and [Linux desktop guide](docs/linux-preview.md) for source coverage and project requirements.

## Privacy and local storage

Your memory database and search index live on your computer. Uuli uses PostgreSQL with pgvector on Mac and PGlite on Windows and Linux. Connected providers can receive your questions, selected text, relevant passages, files or requested window images, depending on your choices. Background tasks can also use your AI. [Passwords and sign-in codes](PRIVACY.md#passwords-and-sign-in-codes) in enabled sources or chat text can be stored or shared. Review sources and selections before sharing. Private mode turns off AI requests.

Dictation runs locally. Uuli can speak replies locally with Pocket TTS. If you select ElevenLabs and supply a key, the words to be spoken go to ElevenLabs.

Uuli can contact GitHub for updates and download models. Failure and performance reporting are optional. The daily usage count has its own switch, preselected for new Fully connected setups. Review these choices in Settings.

| Desktop | Default profile folder                         |
| ------- | ---------------------------------------------- |
| macOS   | `~/Library/Application Support/Uuli`           |
| Windows | `%APPDATA%\Uuli`                               |
| Linux   | `$XDG_DATA_HOME/Uuli` or `~/.local/share/Uuli` |

To report a problem, open **Settings → Help & support → Export diagnostics** and choose a time range. Review the ZIP before sharing it privately.

See [privacy settings and destinations](PRIVACY.md), the [sharing inventory](docs/sharing.md) and [how to report a security problem](SECURITY.md).

### macOS permissions

In **System Settings → Privacy & Security**, grant Full Disk Access for Messages, Safari history and Calendar, and Accessibility for the floating panel and inserting drafts into other apps. Mac drafts live in `~/Documents/Uuli Drafts` or, when Documents syncs to iCloud, `~/Library/Application Support/Uuli/Drafts`.

## Build from source

Clone the repository and use Node 24.

```sh
git clone https://github.com/uulicom/uuli.git
cd uuli
```

For **Windows**, follow [Build from Windows](docs/windows-preview.md#build-from-windows) for the MSVC toolchain, WebView2 and installer steps. For **Linux**, follow [Build from source](docs/linux-preview.md#build-from-source) for native dependencies and package commands.

### Develop on macOS

Install Xcode Command Line Tools (`xcode-select --install`) and [Rust](https://rustup.rs). The model fetch requires the GitHub CLI signed in with access to the private `uulicom/uuli-models` repository.

```sh
rustup target add aarch64-apple-darwin
npm ci
npm run fetch -w @uuli/models
npm run dev -w @uuli/core
```

Leave the server running. Open the sign-in link it prints to use the browser, or run `npm run shell -w @uuli/desktop` in a second terminal in the same folder for the desktop window, menu bar and global shortcut. The first Rust build takes a few minutes. In development, macOS may request permissions for the terminal. The dev server uses a separate profile in `~/Library/Application Support/Uuli (dev)`.

### Build Uuli.app

Stop the dev server to free port 4600. Then run the following commands.

```sh
npm run bundle -w @uuli/desktop
open apps/desktop/src-tauri/target/aarch64-apple-darwin/release/bundle/macos/Uuli.app
```

The local build is signed ad hoc for your Mac. See [desktop signing and packaging](apps/desktop/CLAUDE.md) for details.

## Layout

See [CLAUDE.md](CLAUDE.md) for the layout, the hard rules and where each part is documented.

## Review chat actions

[Open the chat action lab](https://supreme-dollop-jkynqyr.pages.github.io/) with your repository access. Search for a card, try its different states and switch to Compact to check a narrow layout. Copy link points to the selected example. Propose a change opens a GitHub issue for you to edit before submitting. Please use fictional details.

The lab simulates actions with sample data. To preview your edits, run `python3 -m http.server 4770 --bind 127.0.0.1 --directory apps/chat-lab/site` and open [the local lab](http://127.0.0.1:4770/).

## License

[Apache-2.0](LICENSE).
