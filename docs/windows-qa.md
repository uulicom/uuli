# Windows desktop checks

Use a disposable profile for each run. The garden sample needs no login. Live AI tests use an account's allowance and require permission from its owner. Keep screenshots, logs, installer files and account information out of Git.

## Run the desktop test

Use a Windows checkout with Node 24, the project dependencies, WebView2 and the [Windows preview](windows-preview.md). Close any existing garden sample. The regular app can stay open.

```powershell
npm run test:windows-ui -w @uuli/desktop -- --screenshots
```

By default this opens the installed app. To check an unpacked build, append the full path to its `uuli.exe`. Keep `node.exe` and `server` beside it. Omit `--screenshots` for a run with no saved pictures.

The [test](../apps/desktop/scripts/windows-ui.mjs) opens the actual desktop window with its own temporary WebView2 profile. It finds that profile's loopback debugging port, preserves the system font and media preferences, verifies the garden sample flag and uses the app on port 4688. It closes only the sample it started. The optional screenshots remain in the separate folder printed at startup.

The test maximizes the sample, restores it and resizes the Windows frame itself. At each size it compares the page dimensions at the current display scale with the space inside the native frame. A viewport override alone can leave empty space below and beside the page. The panel check uses the panel route in the temporary frame because the sample leaves the system shortcut alone.

1. Start the sample. Open **Customize what Uuli touches** and check that **Chat app alerts** starts off. Turn it on and go back. Check that the footer below **Get Started** includes chat app alerts and that the review has no duplicate switch. Choose **Get Started**. The local reveal should find five files in three folders, six active minutes in Edge and two alerts from two apps. Pause the reveal. Press Escape to reach Home.
2. Search for garden with Ctrl+K. Open Café Garden Project, check for Show in File Explorer and go back. Add a task, return to Tasks, complete it and undo. Press Ctrl+N and choose **New chat** from the menu. Type a draft and press Enter. Send must remain disabled and the draft must stay intact. Check that the sample explains how to use AI in the regular app.
3. Search for **Volunteer rota**. Open the saved draft, edit it, reload and undo. Compare the file with the original. Switch between Chats and Runs, add a folder, check the shield for its connection access and open Folder settings. Go through More to Memory and open Connections from the rail. Visit the People page and the old voice link.
4. Check the main pages, all four agent tabs, the saved draft and ten settings sections in Light at 860 × 620 and Dark at 1280 × 820. Check that the desktop accepts the appearance command and the landscape stays behind the controls. Widen the sidebar to half the window. Check the compact panel at 360 × 420. Delay a fictional response, change selections and make sure the old answer cannot appear.
5. Check for page exceptions, server errors, broken images, horizontal overflow, clipped navigation and incorrect platform terms. Make sure **New chat** stays above **Chats** and **Runs** in the sidebar. Inspect the screenshots too. A button can be present and still be hard to reach.

## What was exercised on Windows 11

The test machine ran Windows 11 on Arm in Parallels. The Arm64 app ran natively and Windows translated the x64 app. The following hands-on checks used temporary data in the desktop app during development. The automated run above covers a subset.

On 22 December 2026 we tested the Windows worktree based on `main` at `10f31454`. The app unpacked from each unsigned installer passed all 73 desktop checkpoints. We repeated all 73 on the upgraded per-user Arm64 installation. All 7,685 Arm64 and 7,684 x64 server files matched their respective staging directories. We also checked the sidecar and the native executable, which changes its three-byte bundle type when packaged.

### Tasks and Your day

The installed Arm64 app used a disposable profile with fictional files and Edge history. We created two tasks, set a due date for tomorrow, edited a title, chose High priority, started and paused a task, saved a note and checked the details after reloading. Search, In progress, completion, archiving and both Undo actions passed.

We reproduced a browser visit returning from the end of a Breather. After the fix, we ran the two-minute watcher in the Arm64 desktop app and the Mac Core UI with fictional Edge history. Both visits made while paused stayed out on the immediate read and the next automatic sweep. Your day showed the new visit and both tasks without a reload. The Windows test also checked that both files created while paused stayed out and the file created after resuming appeared. Turning collection off stopped further activity.

To repeat in an isolated profile, enable files and browser history and wait for the first read. Take a Breather until you turn it back on. Create a file and visit near the end of the pause. Reload and resume. After the immediate read, create another file and visit. Leave **Your day** open for the next two-minute sweep and allow up to 20 seconds for the status poll. Verify that only the new activity appears. Check the [browser tests](../apps/core/test/watch-gaps.test.ts) for delayed history writes and visits within the same second as resume.

At 200% scaling we checked the native Windows frame separately. The title bar and page followed Light and Dark. After restarting, the saved Light choice was restored. Changing to System picked up the Windows dark app preference. To reproduce this check with Playwright, keep `noDefaults: true` when connecting to the existing WebView2 instance.

| Area                                        | What to check                                                                                                                                                                                                                                                                  |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| First run                                   | Try all three choices, back and skip, muted narration, Private, chat alerts off and on, folders, topics to leave out, and the day switch. Reload the choices. Read, pause and replay the reveal, then go Home.                                                                 |
| Home and navigation                         | Open the palette by keyboard, search local history, open a result, expand the sidebar and try both themes. In the offline sample the Home action opens search.                                                                                                                 |
| Chat and folders                            | Send, reload, follow up, find text, rename, attach and remove a long file name, archive and undo. Move a chat, change folder defaults, and start a chat there. Check Plan and Ask me.                                                                                          |
| Mira and other agents                       | Try a direct question and a mention. Preserve a blocked draft through the privacy link. With a test provider, fail a single recipient and retry it, then repeat a two-agent exchange. Check the invite menu with mouse, keyboard and Escape.                                   |
| Saved drafts and task attachments           | Save a draft, find it by title, attach it to a task and detach it. Confirm the file remains. Edit, reload, undo and compare the original bytes. Change the same file outside Uuli and confirm the editor preserves the external edit and offers recovery.                      |
| Tasks, What matters and Your day            | Add, edit, search, prioritize, start, finish and undo. Check notes after reload, a new date, an item added from chat, removal and Undo. Pause and resume collection.                                                                                                           |
| Agents, Workflows, Activity and Connections | Create and edit an agent and a two-step workflow. Check permission limits and activity. Open a hosted preset and confirm a local command is refused. Keep execution that needs an unsupported sandbox off.                                                                     |
| Organize and Buckets                        | Review and cancel a move. Change a filter and confirm only the intended file moves. Undo and compare the bytes. Try a single file, restore from the Recycle Bin, add and rename a bucket, and check calendar controls.                                                         |
| Memory, Mirror, Defender and usage          | Filter and inspect the memory graph, zoom, inspect linked and empty states, open alert details and switch usage ranges. Check tooltips in the small window.                                                                                                                    |
| Settings                                    | Walk Overview, Memory & writing, Tasks & day, Sources & folders, AI providers, Actions & permissions, Voice & desktop, Privacy & data, Activity & undo and Help & support. Verify changes survive reload. Forget the fictional chat alerts and check the other sources remain. |
| Data controls                               | Export a date range and inspect the archive. Back up and restore the fictional profile. Check a password mismatch and a vanished input file.                                                                                                                                   |
| Voice and floating panel                    | Play the local voice. Simulate microphone denial and a tone. Feed the offline voice preview through Hold to talk and review the text before inserting it. Check selection changes and the manual copy path when clipboard access fails.                                        |
| Unavailable pages                           | Check the People explanation and the legacy voice link to Windows microphone settings. The global voice pill and native work sessions remain unavailable.                                                                                                                      |

### Restored data and unavailable actions

Use the [calendar tests](../apps/core/test/settings-calendar.test.ts) and [task tests](../apps/core/test/list-states.test.ts) to distinguish a saved read from a live connection. On Windows a previous calendar read keeps its date and count until the user chooses Forget. Uuli can make a calendar file from a task but cannot move an existing event in a local calendar.

In the garden sample check that **Note my day**, window titles, AI sorting and **Add connection** are unavailable. In a separate regular profile check that the controls follow the user's choices. Never connect a live account as part of the offline check.

### Voice

On both architectures we fed the local voice preview into **Hold to talk** through a synthetic audio input. The preview played through the transcription path, the input track stopped, and **Use transcript** inserted the words without sending them. The model spelled the name “Uli” instead of “Uuli”. Check names before sending. The test did not use the microphone.

## A real Mira turn

Start with an empty temporary history and day collection off. Disable tools. Pick the provider in Uuli. Ask Mira for one sentence about free seats in a fictional room. Reload and check the saved answer. With text sharing restricted, check the notice that earlier messages stay out. Enable sharing only for an empty test profile before asking a follow-up that depends on the previous message.

In an earlier build a successful provider could leave its working directory locked briefly. Cleanup threw before the answer was saved. [The regression test](../apps/core/test/provider-cleanup.test.ts) holds that lock with a real child process on Windows. The app now retries cleanup independently. It records only the cleanup outcome. The restricted chat path also skips a search for passages it cannot send.

The desktop check reproduced this on the earlier preview. A fictional provider answered **Agents → Mira → Send to Mira** and held the folder for 2.6 seconds. The CLI exited successfully but the app showed an interrupted answer. We reopened that same disposable profile in the new Arm64 installer payload and clicked **Try again** once. With the same lock, Uuli sent one request, showed the answer, recorded a recovered cleanup and kept one copy of the reply after reload. This checked an existing conversation across builds. The two executables used separate directories.

In the x64 package the same simulated lock on the first request produced one answer, no leftover directory from that request and one saved reply after reload. The separate **@Mira** test on Arm64 deliberately failed the guest, then used **Ask Mira again**. The failed attempt and the new answer remained visible as separate turns.

These were individual live observations after the fixes in an Arm64 desktop candidate. Latency varies by account, machine and provider.

| Provider    | Fictional capacity and reservations | Saved result after reload | Time to answer |
| ----------- | ----------------------------------- | ------------------------- | -------------- |
| Codex       | 24 seats, 7 reserved                | 17 available              | 4.2 s          |
| Claude Code | 20 seats, 8 reserved                | 12 available              | 4.4 s          |
| Antigravity | 28 seats, 9 reserved                | 19 available              | 25.9 s         |

With sharing enabled, Codex also used the earlier exchange to get 15 after two more reservations. The remaining failure and recovery checks used a controlled local provider. The garden sample cannot make a live AI request.

## Before a public release

- Repeat the desktop test on a physical Intel or AMD system and a physical Arm system. Check display scaling, multiple displays, keyboard-only use and a screen reader. Try the actual default microphone. The synthetic round trip transcribed the name “Uuli” as “Uli”.
- Test [Windows data and connected apps](windows-data.md) with a consenting test account. Check real notifications, unavailable sources, permission revocation, a read-only service operation and day collection across sleep and lock. The fixture tests do not establish live access to a service.
- Check the [installer and signing steps](windows-preview.md#release-checks), including clean installation, replacement of an older preview, uninstall and launch from Start. Keep the public release with the owner.
