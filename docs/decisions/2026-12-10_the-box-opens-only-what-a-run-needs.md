# The box opens only what a run needs

Decision (2026-12-10, @joshxpierce, after a prompt-injection audit of the box): a work session's box stays `(allow default)` with sandbox-exec, and closes each way out the audit found, each tried on this Mac first. A package download reaches only its registry's hosts, through a proxy of Uuli's own, with package scripts and builds off. Every other run reaches no port another program listens on. Writes never touch a `.git`, an AI app's folder, editor tasks, git hooks or, outside a download, a `package.json`, at any depth. Reads match a chat's read_file: no login dot-folder but build tools, no `~/Library` but build caches, no key file. Programs start only from known places.

Why: the threat is text planted in a message, page or file that steers the AI to write and run something. Before this, a download run had the whole internet, so an AI-written preinstall script or `build.rs` could send the repo anywhere; a user's own proxy on localhost did the same for any run; `defaults write` went through cfprefsd past the box's file rules; a nested `.git/config` could plant `core.fsmonitor`; and the box read `~/.zsh_sessions`, `~/.cargo/credentials.toml` and the like.

## What the escape tests showed (10 Dec 2026, this Mac, macOS 26)

- launchd: refuted. A copy of `/bin/launchctl` is killed by macOS itself (code 137), even outside the box. `SMJobSubmit` from a program built for the test fails in any sandbox-exec profile, even `(allow default)` alone (launchd error 4); unboxed it works. Kept: `launchctl` refused by path, and `(deny job-creation)`.
- cfprefsd: confirmed. `defaults write ai.uuli.boxtest ...` wrote `~/Library/Preferences/ai.uuli.boxtest.plist`. `(deny user-preference-write)` did not stop it. Closed by refusing `com.apple.cfprefsd.agent` and `.daemon`: a write then falls back to the file, which the box refuses. `defaults` is refused by path too. Checked with `CFPreferencesSetAppValue` from Python as well.
- A user's proxy on localhost: confirmed. A CONNECT proxy outside the box on 127.0.0.1 carried `curl https://example.com` to a 200. Closed: before each run Uuli reads the listening ports (`netstat`) and refuses each, unless its program's working folder is inside the session folder (`lsof`). Uuli's own port is always refused.
- A nested `.git`: confirmed. `git -C sub init` and `core.fsmonitor` in `sub/.git/config` were written. Closed at any depth, with `.claude`, `.cursor`, `.codex`, `.windsurf`, `.gemini`, `.vscode`, `.husky`, `.githooks` and `.envrc`.
- Also found and closed: Spotlight (`mdfind` counted files in `~/.ssh`), and signals to any of the user's processes (`kill -0` reached them).
- sandbox-exec quirk: one `(remote ip "localhost:*")` allow ignores a later deny for `::1`. IPv4 and IPv6 are written as separate rules.

## The rules

- Network: localhost, minus the ports read before the run. A scan that fails leaves no localhost port open. Unix sockets only in the run's temp folder.
- Downloads: each runs as its own words, never through `bash -c`. npm, pnpm and bun get `--ignore-scripts`; the environment also sets `npm_config_ignore_scripts`, `YARN_ENABLE_SCRIPTS=false`, `PIP_ONLY_BINARY=:all:`, `UV_NO_BUILD` and `UV_NO_INSTALL_PROJECT`, which beat a config file in the folder. `cargo build` is no longer a download: `cargo fetch`, then a build offline.
- The proxy (`live/proxy.ts`) listens on 127.0.0.1 for one run and tunnels only to that download's hosts on https: `registry.npmjs.org` (and Yarn's own), `pypi.org` and `files.pythonhosted.org`, `index.crates.io`, `static.crates.io` and `crates.io`, `proxy.golang.org` and `sum.golang.org`, or the git remote's host. It closes when the run ends, so nothing left running keeps the internet. The run's output names any host it refused.
- git: `fetch` and `pull` name a remote the repo has, or none (its https remotes); a link must be one of the repo's remotes or one the user typed this turn. No ssh. `%` is no longer a plain word. The ledger row is `git:<host>`, never the path.
- Reads: a login dot-folder, `~/Library`, a key or password file, another repo's `.git` are shut; tool folders (`.nvm`, `.cargo` but its credentials, `.rustup`, `.npm`, `.cache/uv`, `.local/share/uv`, `Library/Caches/pip` and the like), PATH folders, the folder and its git folder (a worktree's shared one too) reopen. Metadata stays readable so tools can resolve a path. Keys, logins and AI app data stay shut whatever reopened them.
- Programs: only from `/bin`, `/usr`, `/opt`, `/nix`, `/Library/Developer`, `/Library/Frameworks`, Xcode's Developer folder, PATH, the tool folders, the folder and the temp folder. An app bundle's own program is refused, but Python's framework stub, which every macOS Python starts through.

## Measured (10 Dec 2026, this Mac)

- In the box: `git status` and Prettier in this repo, `npm test` of `packages/contract` (28 pass), `cargo test --offline`, a Python venv, `clang` build and run: all fine. The port scan adds about 70 ms.
- Downloads through the proxy: `npm install left-pad` (0.6 s, the preinstall did not run), `git fetch origin` and a clone from GitHub, `cargo fetch`, `pip install -r`, `uv sync`. A preinstall forced on still could not reach example.com.

## Not chosen

- `(deny default)`: Apple documents no stable list of what Node, git, cargo and Python need, and a miss breaks every run. Specific denies on the allow-default profile instead.
- Hosts in the sandbox profile: sandbox-exec takes only `localhost` or `*` as a host, never a name.
- Refusing the folder's own programs: builds and tests run what they build. A program built in the folder meets the same walls as any other.

## Residual risk

- A download may still carry data to an allowed host in a request's path (a package name, a git path). No registry shows those to a stranger, but it is not nothing.
- A download's own manager could write a tampered package into a cache that later runs outside the box; scripts and builds are off, so only the manager writes there.
- A port opened by another program after the scan is reachable. A database a repo's tests need that runs outside the folder is not.
- `uv run` and other tools that write their cache outside a download fail; the AI runs `uv sync` as a download first.
- Corporate proxies are not used: the proxy connects directly.

Code: `apps/core/src/lib/server/live/` (`box.ts`, `proxy.ts`, `ports.ts`, `fetches.ts`), `apps/core/test/box.test.ts`.
