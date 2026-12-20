# Play a connected video inside a chat

Decision (2026-12-20, Uuli Dev)

Installed Uuli for Mac and daily Dev offer Play in Uuli for video links in a saved answer. A link can name a file, label an extensionless address as a video or carry a direct video address in a media viewer fragment. Show the actual video host. Play contacts it. After loading a clip you can enable Always Download Videos for that exact host. Save the opt-in time. Only new answers in open chats since then qualify. Skip automatic loads in private mode and never play them automatically. Let the user cancel a transfer or turn off that host on its card. Keep the original link available if playback fails.

Use the stored answer for the selected chat, line and clip. Check that the destination still matches the host on the card. Record the destination and byte count in the page ledger before looking up the host. Use HTTPS, pin a public address, send no cookies and follow no redirects.

Check MP4, M4V, MOV and WebM container headers before sharing the clip with the local player. Refuse incomplete responses and other formats. Stream into an unlinked private file. Show bytes and circular progress and time out only on a stall. Check disk space before and during the transfer. Warn below 256 MB free after download. Download anyway retries just that clip when it fits. Serve local byte ranges only with the matching card and random ticket. Release the temporary copy on Remove copy, leaving the chat or after an hour without reads. In private mode closing the player releases the copy immediately. Elsewhere Hide player pauses playback and keeps up to three hidden clips per open chat for up to one hour, oldest removed first. Replay uses the same local ticket. Never put the video or link in diagnostics.

Code in HostedVideo.svelte, hosted-video.ts and server/ai/page.ts.
