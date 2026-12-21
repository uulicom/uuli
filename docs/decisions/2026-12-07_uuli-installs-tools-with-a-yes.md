# Uuli installs tools with a yes

Decision (2026-12-07, @joshxpierce: "if the tool doesn't help someone perform work, but with knowledge of who they are, we don't have a product worth installing for most people"; asked why Uuli cannot install tools the way Claude Code or Codex can): a chat's AI may install a tool the job needs, and a work session's package commands may download packages, each with the user's yes. The yes is a click: Install on the card, or "Allow downloads" on the session bar. Every install has Uninstall; every download has the folder's Undo. Nothing installs or downloads on its own.

Amended 2026-12-10 (@joshxpierce, after a prompt-injection audit): the switch starts off, and words in the chat never run an install, not even the user's own. A package's install script runs as the user, outside the box, and Uninstall cannot undo what it did, so for the consent gate an install is never undoable. `2026-12-10_after-someone-elses-words-every-change-waits.md`.

Why: a chat that can write and run in a repo still stopped at "install jq yourself". Doing the work means getting its tools too. Why the click only: a line planted in a page or a file could steer the AI to an install that "rests on" the user's words, and the install script then runs with everything the user can reach.

## Installing a tool

- One tool, `install_tool(manager, package, why)`, with `cask` for a Homebrew app.
- Managers: Homebrew (`brew install`, a formula or a cask), npm (`npm install --global`), pipx, pip (`python3 -m pip install --user`) and uv (`uv tool install`). Nothing else: never `curl | sh`, a script from a URL, or `sudo`.
- The package's name is checked for shape in code: no spaces, flags, links, paths or shell signs. A Homebrew tap (someone's own repo) is refused.
- During a chat, the Install card shows the package, manager, registry, reason and exact command. The same tool call waits for the click and the install. The chat’s idle clock pauses for both. Nothing asks the registry before the click. Earlier cards under saved answers still work.
- It runs only on the user's click on Install, with a one-time code only the page holds. "Install cowsay" or "installs are fine" in the chat still shows the card.
- It runs outside the box, as the user, with the internet, at most 10 minutes. Then its whole process group ends. Homebrew runs with analytics, hints and auto-update off. The card shows the end of the output. The waiting chat gets the result, filtered command output and version when the package manager reports one locally. The version check runs the package manager alone.
- While it runs, Uuli's own pages answer only pages open before it started (`live/guard.ts`), so a package's install script cannot press anything in Uuli.
- A tool that is there already is not installed again, and gets no Uninstall: Uuli never removes what it did not install.
- Homebrew missing: Uuli says what it is and gives the one line from brew.sh for the user to paste in Terminal. Uuli never installs Homebrew.

## Downloading packages in a work session

- In a repo's work session, these may download, each as one plain command: `npm`, `pnpm`, `yarn` or `bun` install, ci or add; a virtual environment's own `pip install -r` in the folder; `uv sync`; `cargo fetch`; `go mod download`; `git fetch`, `pull` or `clone` over https. Each runs as its own words, never through a shell, with package scripts and builds off, and reaches only its registry's hosts through a proxy of Uuli's own; git reaches only the repo's remotes or a link the user typed (2026-12-10, `2026-12-10_the-box-opens-only-what-a-run-needs.md`).
- A flag that points at another registry or config, a link that is not https, a second command (`;`, `&&`, a pipe) or a shell sign makes it not a download. A download inside a longer command is sent back to run on its own.
- A click in Session details or on the inline download request allows downloads. The card shows the command and checkout. When install requests are off it explicitly offers to enable them too. An approval resumes the waiting command only in the same live session. It ends with the session. Every other command stays on localhost.
- Still in the box: writes only in the folder, plus the managers' own caches (`~/.npm`, `~/.cache/uv`, `~/Library/Caches/pip`, `~/.cargo/registry`, `~/go/pkg/mod` and the like). A git download may also write the folder's `.git`, never its config, hooks or info.
- `git push` stays off.

## What leaves, and Undo

- Before an install or a download, a row in "What left this Mac": the manager and the registry ("To Homebrew", "To the npm registry", "To PyPI"), or for git `git:` and the remote's host, how many packages it names, never file text or a link's path.
- An install is kept in Uuli's data (`changes/installs.json`): the manager, the name, when, how it ran. Uninstall is the manager's own (`brew uninstall`, `npm uninstall --global`, `pipx uninstall`, `pip uninstall --yes`, `uv tool uninstall`); for Homebrew it also clears that package's download from Homebrew's cache.
- A download's files are the session folder's, kept first like any command, so Undo puts them back. A `git pull` moves the branch; Undo puts the files back, not the branch.

## The switch

- "Let Uuli install tools when you say yes" (`AccessChoice.liveInstalls`), under "Let Uuli change files when you ask", which it needs. Off until the user turns it on (2026-12-10): a new setup writes false, and absent means off. Off: no `install_tool`, no downloads.
- Settings lists "Tools Uuli installed", each with Uninstall.

## Measured (7 Dec 2026, this Mac, a copy of an invented person)

- A chat asked for a cow in the terminal: the AI asked for `brew install cowsay`, the card showed, Install took 2.8 s (62 files, 92.6 KB), Uninstall 0.6 s. Afterwards `brew list cowsay` failed and its files were gone. Homebrew had kept the download in its cache, so Uninstall now also runs `brew cleanup --prune=all` for the package (tried by hand: it took the cached files).
- In a work session with downloads allowed, `npm install` of one small package took 0.4 s in the box and changed only `package-lock.json` among tracked files.

## Not chosen

- Installs with no yes, or by a script from a URL: the most a package can do runs as the user.
- Installs on the user's word in the chat (as before 2026-12-10): the AI writes `because`, and a planted line can steer it.
- Downloads for every command in a session: a command the AI wrote could then send the repo anywhere.

Code: `apps/core/src/lib/server/live/installs.ts`, `live/fetches.ts`, `live/box.ts` (`net`), `routes/api/chats/[id]/installs`, `routes/api/installs`, `lib/chats/InstallCard.svelte`, `lib/settings/LiveInstalls.svelte`.
