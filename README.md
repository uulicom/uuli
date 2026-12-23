<p align="center">
  <img src="docs/uuli-readme-header.jpg" width="100%" alt="Uuli. The AI that knows you.">
</p>

# Uuli

Uuli builds your personal memory on your Mac.

Setup downloads about 85 MB for local search. Voice, dictation and reactions download more model data as needed. Uuli keeps these files on your Mac across updates. These downloads send no personal content.

Uuli runs on the Mac only: Apple Silicon, macOS 13 or later. The repo holds Windows code too; it is experimental and unsupported, and no Windows release ships (`docs/decisions/2026-12-10_uuli-launches-mac-only.md`).

Press one button and Uuli reads your Mac: the apps you use and how often, your code history, what you browse and search, your documents, and, only if you switch them on, your messages and your calendar. It sorts what it finds into connected memory on your Mac, then your own AI (Claude Code, Codex or Grok Build, on your plan) writes a reveal of who you are.

After that, Uuli is a dashboard:

- **Chats.** Ask Uuli anything about you, in as many chats at once as you like.
- **Your day and your list.** With "Note my day" on, Uuli notes messages, chat alerts, pages, files and the app in front as they happen, and keeps what matters: what people asked of you, what you said you would do, problems reported to you, and dates ahead, kept true as plans change. Replay any day, discard anything, or take a breather and Uuli reads nothing until you are back.
- **Uuli in other apps.** Control Option U, or the menu bar icon, opens Uuli over any app: draft a reply to what you selected and put it in the text box (you press send), explain something, or remember it.
- **Organize, People, Defender.** A tidy plan for your folders with Undo; the people in your Photos; and a read-only security check of your Mac with plain fix steps.
- **Your AI, connected.** Claude Code, Codex and Grok Build on Mac can ask Uuli for context through MCP. Choose Connect for each profile you want to use. If you connected Codex before, reconnect once in Settings and restart Codex.

- **Local first.** Memory is Postgres with pgvector, running inside the app. Embeddings and speech to text run on your Mac.
- **Guardrails first.** Uuli screens for recognizable passwords, keys and one-time codes before storage and sharing. Filters can miss secrets. Leave out a folder, an app, a person or a source, and nothing from it is kept. A rule such as "never tell my team about the surgery" is a topic your AI leaves out of what it writes for the people the rule names.
- **Its voice, on your Mac.** Uuli uses its bundled Pocket TTS voice by default. You can select ElevenLabs with your own key. Only then do the words spoken go to ElevenLabs.
- **Open source.** Apache-2.0.

**What leaves your Mac.** Your memory database lives on your Mac. Sharing diagnostic reports with New Altitude is optional and off by default. You can inspect the last report in Settings → Diagnostics. You choose whether to connect an AI. Depending on your choices, a provider can receive passages, names, window images you request and background requests such as sorting messages or suggesting next steps. Private skips the AI connection. The Mac updater can still contact GitHub.

Review [privacy settings and destinations](PRIVACY.md), the [generated sharing inventory](docs/sharing.md) and [how to report a security problem](SECURITY.md).

## Run it on your Mac

### What you need

- An Apple Silicon Mac on macOS 13 or later.
- Xcode Command Line Tools: `xcode-select --install`.
- Node 24 or later: `node --version` should print `v24` or higher.
- Rust from [rustup](https://rustup.rs), with the Apple Silicon target: `rustup target add aarch64-apple-darwin`.
- Claude Code, Codex or Grok Build 1.0.77 or later, installed and signed in. Uuli uses your own AI for the reveal, chats and drafts.

### Get the code

1. `git clone https://github.com/uulicom/uuli.git`
2. `cd Uuli`
3. `npm install`
4. `npm run fetch -w @uuli/models`. This downloads the bundled models from the private `uulicom/uuli-models` repo and Parakeet V2 from Hugging Face, with models.uuli.com as a fallback. It needs the GitHub CLI signed in (`gh auth login`) with access to that repo.

### Run the desktop app while you work on it

The Mac window shows the dev server, so code changes appear without a rebuild.

1. `npm run dev -w @uuli/core`. Leave it running. It serves Uuli on http://127.0.0.1:4600.
2. In a second terminal, in the same folder: `npm run shell -w @uuli/desktop`. The first Rust build takes a few minutes; then the Uuli window opens.

You can also skip step 2 and open http://127.0.0.1:4600 in a browser. The menu bar item and Control Option U only work in the window.

### Build Uuli.app

1. Stop the dev server if it is running. The app quits at launch if anything already answers on port 4600.
2. `npm run bundle -w @uuli/desktop`.
3. `open apps/desktop/src-tauri/target/aarch64-apple-darwin/release/bundle/macos/Uuli.app`. Drag it to Applications to keep it.

The build is signed ad hoc, for your own Mac. It is not notarized, so a copy sent to another Mac is blocked by Gatekeeper. A release is signed with a Developer ID, with the hardened runtime and library validation on, and notarized by Apple: see "Signing a release" in `apps/desktop/CLAUDE.md`.

### Permissions

Setup walks you through these in System Settings, Privacy & Security:

- **Full Disk Access**, to read Messages, Safari history and Calendar.
- **Accessibility**, for Control Option U and putting a draft into another app.

In `npm run shell`, macOS asks about your terminal app instead of Uuli, so grant them to the terminal while you develop.

### Where things are kept

- Memory: `~/Library/Application Support/Uuli` for the app, and `~/Library/Application Support/Uuli (dev)` for the dev server, so the two never mix.
- To report a problem, open **Settings → Help & support → Export diagnostics**. Choose a time range. Uuli saves a ZIP in Downloads for you to share privately. An interrupted chat can export just that request and nearby activity.
- Drafts: `~/Documents/Uuli Drafts`, or `~/Library/Application Support/Uuli/Drafts` when Documents syncs to iCloud.

## Layout

See `CLAUDE.md` for the layout, the hard rules and where each part is documented.

## Review chat actions

[Open the chat action lab](https://supreme-dollop-jkynqyr.pages.github.io/) with your repository access. Search for a card, try its different states and switch to Compact to check a narrow layout. Copy link points to the selected example. Propose a change opens a GitHub issue for you to edit before submitting. Please use fictional details.

The lab simulates actions with sample data. To preview your edits, run `python3 -m http.server 4770 --bind 127.0.0.1 --directory apps/chat-lab/site` and open [the local lab](http://127.0.0.1:4770/).
