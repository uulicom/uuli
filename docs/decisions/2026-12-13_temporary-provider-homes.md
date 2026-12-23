Decision (2026-12-13, owner): Give each prompt a temporary home and restrict access to the login.

This limits what the AI app Uuli starts can open by itself. It never limits what Uuli reads or what a chat asks Uuli for: a chat can open past AI sessions through Uuli (`2026-12-23_a-chat-can-open-your-ai-sessions.md`).

Keep sign-in working without the app loading previous sessions on its own. Path-bound logins keep their identity. Only approved setup can read plugin folders. Claude and Codex inherit Uuli’s Mac file restrictions, including external tools. Grok applies its native strict profile because macOS refuses nested sandboxes.
