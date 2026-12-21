Decision (2026-12-21, @joshxpierce and Codex): Let a saved Developer Mode chat keep using the approved checkout for spoken requests, attachments, restarts and parallel briefs that the user explicitly approved. Recheck the folder grant for each worker and tell the user when workers share a checkout. Queue a different AI for a new turn. Keep active commands alive during long builds.

Build IDs, long numbers and hashes should survive in developer conversations. Keep structured credential, access code and Keychain checks. Screen and limit native tool details before showing them in chat. Keep commands and output out of logs and saved activity. File paths, Git change counts and exit codes can stay with the answer. Git reports the checkout relative to its starting commit, including earlier edits.

See apps/core/src/lib/server/ai/native-progress.ts, chat-progress.ts, chats.ts and live/start-chats.ts.
