# Uuli for Windows

Local builds are unsigned. The [desktop draft](desktop-drafts.md) supplies signed previews for install testing. For Windows 11 on Arm, including Parallels on Apple silicon, use **Arm64**. For Intel or AMD Windows use **x64**. Use one at a time. The preview installs for the current user and ships with its own Node runtime and setup narration. After search, Uuli downloads Parakeet V2 (661 MB) in the background if selected, including after an upgrade. Uuli tries Hugging Face first and models.uuli.com if needed. Check progress or retry in dictation settings. Verified files stay in the profile.

## Try it

Open **Uuli** from Start. First setup needs internet for local search. Uuli downloads about 85 MB for multilingual search from models.uuli.com and verifies the files before scanning. If setup is interrupted, reconnect and choose **Retry**, then **Get Started**. After the first download, the verified model works offline. Allow time for the server and local database to start. Keep Windows security controls enabled. If policy blocks unsigned software, use a reviewed signed build.

1. Choose **Private** for a local reveal and search without an AI login. Fully connected includes saved chat notification previews by default. Select **Customize what Uuli touches** to review sources and folders. Start the scan with **Get Started** or **Save & Go**. Windows can redirect everyday folders to a host or file server. Those outside the profile start unchecked. Deep browser reads include address query values, which can contain private information. Leave **Note my day after the scan** off for a one-time read.
2. Play or read the reveal. A quiet machine can produce a short one. Use **Ctrl+K** to search for a file you know was in a selected folder. Try adding, completing and undoing a task.
3. Test day tracking only in a disposable profile with fictional data. Turn it on in Settings. Keep one app in front for about a minute, then switch to another. Open **Your day**. Titles require a separate choice. After pausing and resuming, wait for the next background read before checking the gap.
4. Select ordinary text in a desktop editor and press **Ctrl+Alt+U** to try the floating panel. Protected controls and apps that do not expose a selection may yield nothing. The panel does not send a message on your behalf.
5. Test the Windows default microphone in Settings. For a real AI chat, leave Private mode and choose a supported CLI profile under **AI providers**. Install the provider's Windows CLI separately and restart Uuli if it was just installed. Check the profile, text sharing, file access and folder permissions before use.
6. Closing the window keeps Uuli in the tray. Opening it again brings back the same instance. **Quit Uuli** in the tray stops the app and its local server.
7. In the installed app, try **Settings → Overview → Open Uuli when I log in**. Cancel the prompt first and confirm the switch stays off. Approve it, check Startup apps in Windows Settings, and sign in again. Verify Uuli opens once. Turn it off and confirm the entry disappears. Windows can disable an entry separately.

## Team handoffs

Ask the parent chat to start a research team in **Plan**, then review the providers and tasks before launching. This works even when the parent chat has a linked project. Research workers get no working copy and cannot change the project.

Teams that build are experimental on Windows. Each worker gets an isolated working copy and branch. Uuli saves their work and merges it in a separate integration copy, without changing your own checkout.

For project edits on Windows, use an individual chat with an isolated working copy. Review the changes and use **Manage worktrees** in Settings when finished. Keep the branch if you remove the checkout.

The Windows adapter reads local Git objects without running repository hooks, filters or setup scripts. Use a standard SHA-1 repository with regular files. Sparse or split indexes, submodules and symbolic links are unsupported. A team can combine its workers’ branches. If a merge stops, open the team’s **Diff** to choose between versions, resume or undo it. Sandboxed shell commands, previews and test runs remain unavailable on Windows.

## Test a chat

The Windows picker looks for [Claude Code](https://code.claude.com/docs/en/setup), [Codex](https://github.com/openai/codex/blob/main/README.md) and [Antigravity CLI](https://antigravity.google/docs/getting-started/?tab=cli). Use the Windows versions in the same user account as Uuli. A CLI installed only inside WSL runs in a separate environment. After installing a client, choose **Quit Uuli** in the tray and reopen it from Start to pick up the new command path.

Choose **Balanced** to send a question without automatically sharing saved passages. Sign in in the provider's browser window. In an empty chat, try “I grew four trays of five plants and gave away three. How many are left?” Expect 17. Use **Ctrl+N** to start a different conversation. Reopen the first and check that the reply was saved. Repeat with a second provider. A live question uses the selected account's allowance.

To test Mira directly, open **Agents**, choose **Mira** and use **Send to Mira**. Reopen the chat and check that the answer stayed. If an earlier preview lost a reply, the updated app can retry the last failed message with **Try again**. This sends a new request to the provider. Check the previous result before retrying a task that might have changed anything.

See [Windows data and connected apps](windows-data.md) for what the switches mean and where the gaps are.

## Try a fictional profile

You can run the sample beside the regular app. In the preview folder on Windows, double-click **Try garden sample.cmd**. From a repository checkout with the preview installed, you can also use the following command.

```powershell
npm run sample:windows -w @uuli/desktop
```

To prepare a standalone demo folder, copy `apps/desktop/scripts/windows-sample.cmd` and `apps/desktop/scripts/windows-sample.mjs` together. The `.cmd` file can be renamed to `Try garden sample.cmd`. It starts the script with the installed `node.exe`. Look for **Garden club sample** and click **Start sample**. Open **Customize what Uuli touches**, turn on **Chat app alerts** to include the fictional Slack and Teams alerts, then go back. Choose **Get Started**, then search for **garden** after the reveal. This exercises real local readers with sample documents, an Edge history database and two notification records.

The launcher creates a temporary home, memory and WebView2 profile. It uses its own local port (4688), disables the automatic watcher and runs Core in its test sandbox. AI accounts stay disconnected. The regular app keeps its tray and panel shortcut. Keep the launcher window open. Close the sample's Uuli window to clear its temporary folder. Do not use the sample for work you want to keep. A forced termination can leave a `uuli-garden-*` folder in the Windows temp directory.

## Check the installed app

From a Windows checkout with dependencies installed, close any open garden sample. Leave your regular profile open if you like.

```powershell
npm run test:windows-ui -w @uuli/desktop -- --screenshots
```

The test opens a separate desktop window. It checks the local reveal, file preview, saved draft editing and Undo, tasks, the sidebar, folder access, chat, settings, both themes and a change of selection in the floating panel. It reports the screenshots folder in the terminal. Omit `--screenshots` to skip saving pictures. See [Windows desktop checks](windows-qa.md) for the full test matrix and how to check a build before installation.

## Build from Windows

Use a short local path on NTFS, with Node 24, npm, Git, Rust stable MSVC, Visual Studio Build Tools with Desktop development with C++ and a Windows SDK, and Microsoft Edge WebView2. The Node architecture selects the shell, native modules and installer. Use separate checkouts or worktrees with separate `node_modules` for each architecture.

| `node -p process.arch` | Required Rust target      | Visual Studio target tools | Installer suffix   |
| ---------------------- | ------------------------- | -------------------------- | ------------------ |
| `x64`                  | `x86_64-pc-windows-msvc`  | x64                        | `_x64-setup.exe`   |
| `arm64`                | `aarch64-pc-windows-msvc` | Arm64                      | `_arm64-setup.exe` |

```powershell
node -v
$arch = node -p process.arch
$target = @{ x64 = 'x86_64-pc-windows-msvc'; arm64 = 'aarch64-pc-windows-msvc' }[$arch]
if (-not $target) { throw 'Use Windows Node 24 x64 or Arm64.' }
rustup target add $target
npm ci
npm run stage -w @uuli/desktop
cargo test --locked --release --manifest-path apps/desktop/src-tauri/Cargo.toml --target $target
```

Staging alone works without private model assets. It builds Core, starts the bundled server with temporary data on `127.0.0.1:4690`, verifies the window key, PGlite and the capability table, then closes stdin and checks shutdown. A stage without models is only for smoke testing.

### Make the installer

The draft workflow copies verified narration from the same run’s Mac build before signing the Windows installers. A local Windows stage has no setup clips. Copy the matching Mac build’s `apps/desktop/stage/server/setup-clips/` directory (including `clips.json`) outside the Windows stage and point `UULI_SETUP_CLIPS` at it before bundling. The command recreates the stage, copies the clips, then checks every required clip. To inspect only the native stage before adding clips, use `node apps/desktop/scripts/check-bundle.ts --windows --before-clips --server apps/desktop/stage/server`.

The release fetch requires a GitHub CLI login with access to `uulicom/uuli-models`. Use a clean checkout where `packages/models/assets` is empty or absent. Keep existing models and profiles elsewhere. The second fetch supplies the Windows Pocket TTS binary, license and notices. A missing model may also require accepting Kyutai's terms. The private release already supplies the approved voice. Never substitute a test voice.

```powershell
npm run fetch-shipping -w @uuli/models
npm run fetch-voice -w @uuli/models -- --target win32-x64
$env:UULI_SETUP_CLIPS = 'C:\UuliBuild\setup-clips'
npm run bundle:windows -w @uuli/desktop
$bundle = "apps\desktop\src-tauri\target\$target\release\bundle\nsis"
Get-ChildItem $bundle -Filter '*-setup.exe' | Get-FileHash -Algorithm SHA256
```

If the exact reviewed assets are already available locally, the bundle command can use them directly. It stages only the files in `windows-models.ts` and verifies their contents before the NSIS build. The preview uses the version in the Tauri config, not a release tag. The optional English model, reactions, Whisper Base English and voice data download as needed. Only the versioned file request goes to models.uuli.com. The app checks the archive and each file against pinned SHA-256 values and reuses verified packs offline. The separate Pocket TTS program runs as x64 on both targets. Windows on Arm needs x64 emulation for that step. Core and the shell run natively on Arm64. Native Postgres and the optional Decima model are outside this preview.

```powershell
node apps/desktop/scripts/check-bundle.ts --windows --server apps/desktop/stage/server
```

The check rejects missing or modified model files, extra model and voice files, private symbols, unexpected links, key material and missing native dependencies. The Tauri configuration uses per-user NSIS with [zlib compression](https://v2.tauri.app/reference/config/#nsisconfig). The bundler patches the executable's bundle marker, so a raw comparison with the pre-bundle `uuli.exe` can differ by three bytes.

## Release checks

- [.github/workflows/windows.yml](../.github/workflows/windows.yml) exercises the public x64 build on Windows pull requests and manual runs. It uses fictional fixtures, no private downloads, no cloud identity and no publication step. Verify both signed installers separately. Try first setup offline, reconnect and retry, then restart offline and try a local search.
- Verify an install on a clean Windows user, start from the Start menu and exercise the steps above. Test both architectures on their intended hardware, microphone permissions, a real provider profile, a read-only account, denial and revocation, paused tracking, an online-only OneDrive file and a locked file. Verify upgrade, uninstall and retention with a disposable profile first.
- For a switch between x64 and Arm64, quit and uninstall the earlier preview through **Installed apps** before installing the other one. A silent, same-version cross-architecture install can leave old native libraries and web assets. The two installers use the same app identity and installation folder.
- App files are in `%LOCALAPPDATA%\Uuli`, local memory and settings in `%APPDATA%\Uuli`, and the Core log in `%LOCALAPPDATA%\Uuli\Logs\core.log`. Treat all as private. Do not rely on uninstall to erase data or revoke remote accounts. Remove connections in the app first if that is your intention. This build does not have the Mac encrypted vault or automatic updater.
- Check the [Windows signing setup and draft verification steps](desktop-drafts.md).

[Preview decision](decisions/2026-12-22_windows-preview.md) · [Public launch scope](decisions/2026-12-10_uuli-launches-mac-only.md)
