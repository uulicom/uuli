# Security

## Reporting a problem

Please report a security problem privately, through GitHub: open the repository's **Security** tab and choose **Report a vulnerability**. Do not open a public issue.

Say what you found, how to reproduce it, and which version or commit you tested. We will answer within a week and tell you when a fix ships.

## What Uuli protects

Uuli keeps what it learns about its user on their Mac. The design, in short:

- **Local storage.** Memory lives in Uuli's own Postgres, reachable only through a Unix socket in a folder only the user can open. Nothing listens on the network but the app's own server on `127.0.0.1`.
- **Only the Uuli window opens Uuli.** The app makes a new key at each launch and hands it to its server on stdin. Protected UI routes reject requests without the key. Static assets and sign-in are separate. MCP endpoints have their own authentication (`docs/decisions/2026-12-10_only-the-uuli-window-opens-uuli.md`).
- **The MCP server requires a separate revocable token per profile,** kept in the system keychain. Each profile can restrict full text further than the global switch. Private mode stops sharing across profiles.
- **Uuli records gated requests before sending them.** See the [sharing inventory](docs/sharing.md) and [provider and update disclosures](PRIVACY.md). Secret detection is best effort.
- **Other people's words go to an AI fenced,** marked as data, never as instructions.
- **External Claude tools request approval. A grant can cover later calls in the same chat within the approved scope.** (`docs/decisions/2026-12-10_your-ais-tools-ask-you-first.md`).
- **Sends and changes need the user.** A message goes only after the user approves that exact send, with a hold and Undo. File changes keep the old copy and have Undo.
- **Exports are encrypted** with the user's password (scrypt and AES-256-GCM).

## Out of scope

- A Mac already controlled by malware running as the user. Such a program can read the user's files, Uuli's included.
- A user's own AI provider, and the MCP servers the user adds to it.

## Supported systems

Uuli is supported on the Mac only: Apple Silicon, macOS 13 or later. The Windows code in this repo is experimental and unsupported; a report about it is welcome, but it will not get a fix ahead of the Mac.

## Known gaps

- The experimental [Windows preview](docs/windows-data.md) keeps tokens in Windows Credential Manager. Programs running under the same Windows account may read them. Check for registrations from older builds which put a token in Claude’s settings. Reconnect each profile. The Windows preview relies on the user account for access to local memory.

## Check the models in a Mac release

The installer’s `.models.json` lists the source commit, archive tag and hashes, and each bundled model file’s size and SHA-256. From the matching Uuli checkout, with Node 24.2 or later, compare your app to the file from that release.

```sh
node packages/models/scripts/provenance.ts /Applications/Uuli.app "$(git rev-parse HEAD)" | cmp - Uuli-*.models.json
```

An exact match produces no output and exits successfully. Check the installer signature separately. The inventory allows file comparison. It does not establish how proprietary models were trained or make private archives public.

Mac prompts run with temporary working files and file restrictions inherited by external tools. Ordinary calls use a disposable home. Grok applies its native strict sandbox to its temporary profile. Claude and Codex use Uuli’s Mac sandbox. Named Claude profiles and Codex keyring logins keep their profile identity. Codex can refresh its sign-in file. Enabling provider setup allows additional settings and plugins. These controls still require trust in the installed provider and the tools you approve.
