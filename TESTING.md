# Testing Uuli on your Mac

Thank you for testing. Uuli reads your own Mac and keeps what it learns there. Your data never comes to us. This guide covers setup, what to try, what we already know is weak, and how to tell us what you found.

## Before you start

- **Your data stays yours.** Uuli reads this Mac and sends a question only to the AI you signed in to (Claude Code or Codex). Settings, "What left this Mac" lists every call, in counts.
- **Never paste real content into a GitHub issue,** even though the repo is private. That means no reveal text, chats, names, messages or screenshots of them. Describe what you did and what you expected in invented words. Send anything that needs real content to @joshxpierce directly.
- **Uuli asks before it changes anything.** Moves and new files land with Undo. Installs need your Yes. Nothing is ever sent without your approval of that one send.
- **Calendar changes are off.** Uuli has not changed a real calendar yet. If you want to try it, first make a new calendar called "Uuli test" in Calendar. Then turn on Settings, "Change your calendar when you ask", and ask only about events in that calendar.

## Setup, about 20 minutes

### 1. What you need first

1. An Apple Silicon Mac on macOS 13 or later.
2. Access on GitHub to two private repos: `uulicom/uuli` (the code) and `uulicom/uuli-models` (the models). Ask @joshxpierce if you don't have it.
3. Xcode Command Line Tools: run `xcode-select --install`. If it says they are already installed, that's fine.
4. Homebrew, from https://brew.sh. Check with `brew --version`.
5. Node 24 or later: `brew install node`. Check with `node --version`: it should print `v24` or higher.
6. The GitHub CLI: `brew install gh`.
7. Sign the GitHub CLI in: `gh auth login`. Pick GitHub.com, HTTPS, and log in with a browser. Check with `gh repo view uulicom/uuli-models`: it should print the repo's README.
8. Claude Code (or Codex), installed and signed in. Uuli uses your own AI for the reveal, chats and drafts. Check with `claude --version`. If you have never used it, run `claude` once and sign in.

### 2. Get Uuli and its models

1. `gh repo clone uulicom/uuli`
2. `cd Uuli`
3. `npm install`
4. `npm run fetch -w @uuli/models`. This downloads every model Uuli uses, about 1.1 GB, checks each file, and puts them in `packages/models/assets`. You should see `Done: the models of models-...`.
5. `npm run build-postgres -w @uuli/postgres`. This builds Uuli's own database once, in about 3 minutes.

### 3. Start it

1. `npm run dev -w @uuli/core`. Leave this terminal open; Uuli runs while it does.
2. Open http://127.0.0.1:4600 in a browser. You should see Uuli's first screen.
3. Optional, for the Mac window and the floating panel: install Rust from https://rustup.rs, run `rustup target add aarch64-apple-darwin`, then in a second terminal in the same folder run `npm run shell -w @uuli/desktop`. The first build takes a few minutes.

### 4. Let Uuli read

Uuli asks before it reads anything. When you say yes to messages, the calendar or Safari, macOS needs Full Disk Access for the app that runs Uuli:

1. Open System Settings, Privacy & Security, Full Disk Access.
2. Turn it on for your terminal app (Terminal, iTerm or Warp), or for Uuli if you use the Mac window.
3. Quit and reopen that app, then start Uuli again (section 3, step 1).

### Update to the latest

1. Stop Uuli with Control C in its terminal.
2. `git pull`
3. `npm install`
4. `npm run fetch -w @uuli/models`. It downloads only when there are new models.
5. Start it again: `npm run dev -w @uuli/core`.

### Start over

Uuli keeps everything in `~/Library/Application Support/Uuli (dev)`. To begin again as a new user, stop Uuli, move that folder to the Trash, and start it again.

### If something goes wrong

- **`npm run fetch` says it cannot find the repo:** you don't have access to `uulicom/uuli-models` yet, or `gh auth login` was skipped. Check with `gh repo view uulicom/uuli-models`.
- **`npm run fetch` says a file does not match its checksum:** the download broke. Run `npm run fetch -w @uuli/models -- --force`.
- **Port 4600 is in use:** another Uuli is running. Stop it, or check with `lsof -i :4600`.
- **The reveal or a chat says no AI is connected:** run `claude` once in a terminal and sign in.
- **Uuli's voice does not play:** check that `packages/models/assets/pocket-tts/voices/uuli.safetensors` exists. If not, run step 2.4 again with `-- --force`.

## What to try

1. Press the one button and read your reveal. Is it you? What is wrong or missing?
2. Ask Uuli to plan your day or week.
3. Ask it to find something you saw or said: a page, a file, a message, a scan of a document.
4. Ask for a reply or a draft to someone. Does it sound like you?
5. Keep Your list current for a few days: take things on, tick them off, change dates by chat and by the Add box.
6. Tell Uuli to keep something private from someone, then ask for a draft to that person.
7. Ask it to make something on your Mac: a PDF, a Word file or a spreadsheet.
8. Paste in a message that looks like a scam and ask if it is real.

## What we already know is weak

Please don't spend time reporting these. Tell us if one blocks you.

- **Your list** can keep old dates after plans change, show one thing twice, title items with the raw message, and read dates in the Add box badly. A rebuild is next.
- **A privacy rule** catches related words in what goes to the AI, but not yet in a draft's last check.
- **Safari history** needs Full Disk Access for Uuli's terminal or app. Other browsers work without it.
- **Old Excel and Numbers files** (`.xls`, `.numbers`) are not read. `.xlsx` is.
- **Uuli.app built on one Mac is blocked on another,** because it is not notarized. Build it on your own Mac or use the dev server.

## How to report

Open an issue on GitHub with:

1. What you asked or clicked, in invented words.
2. What you expected.
3. What Uuli did.
4. How bad it is: blocks you, hurts, or minor.

Use **Settings → Help & support → Export diagnostics** or the export button on an interrupted answer. Share the ZIP privately with the maintainer and describe what happened separately. Its timeline uses UTC. Old log files may contain personal details. Leave them out.

For diagnostics changes run `cd apps/core && node --experimental-test-module-mocks --test "test/diagnostic*.test.ts"`. Check the incident and date filters on an invented profile. Inspect every decompressed file and the local database for planted messages, replies, tokens and paths. Check that clearing history removes the events and leaves previously saved ZIPs alone. The Mac staging check must reject an unauthenticated request and write an owner-only ZIP on its temporary profile.
