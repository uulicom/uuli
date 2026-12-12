# Security

## Reporting a problem

Please report a security problem privately, through GitHub: open the repository's **Security** tab and choose **Report a vulnerability**. Do not open a public issue.

Say what you found, how to reproduce it, and which version or commit you tested. We will answer within a week and tell you when a fix ships.

## What Uuli protects

Uuli keeps what it learns about its user on their Mac. The design, in short:

- **Data stays on the Mac.** Memory lives in Uuli's own Postgres, reachable only through a Unix socket in a folder only the user can open. Nothing listens on the network but the app's own server on `127.0.0.1`.
- **Only the Uuli window opens Uuli.** The app makes a new key at each launch and hands it to its server on stdin. Every request without it gets a 401, so other programs, other accounts and web pages cannot read memory or act as the user (`docs/decisions/2026-12-10_only-the-uuli-window-opens-uuli.md`).
- **The MCP server needs its own token,** kept in the system keychain.
- **Every way out is gated and recorded first.** What may leave the Mac, and for which call, is set out in hard rule 1 of `CLAUDE.md` and in `docs/decisions/`. Secrets and one-time codes are dropped before storage and checked again on the way out.
- **Other people's words go to an AI fenced,** marked as data, never as instructions.
- **The user's AI asks before its tools run** (`docs/decisions/2026-12-10_your-ais-tools-ask-you-first.md`).
- **Sends and changes need the user.** A message goes only after the user approves that exact send, with a hold and Undo. File changes keep the old copy and have Undo.
- **Exports are encrypted** with the user's password (scrypt and AES-256-GCM).

## Out of scope

- A Mac already controlled by malware running as the user. Such a program can read the user's files, Uuli's included.
- A user's own AI provider, and the MCP servers the user adds to it.

## Supported systems

Uuli is supported on the Mac only: Apple Silicon, macOS 13 or later. The Windows code in this repo is experimental and unsupported; a report about it is welcome, but it will not get a fix ahead of the Mac.

## Known gaps

- On Windows (experimental), Connect writes the MCP token into Claude's settings file, not the keychain.
