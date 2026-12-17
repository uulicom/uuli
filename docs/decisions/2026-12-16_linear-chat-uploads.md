Decision (2026-12-16, owner): In the daily Codex and Claude previews with connected tools enabled, a chat can share an attachment with Linear for an issue comment. Upload once or remember uploads for this issue, server and profile. Saved permission applies only to a direct upload request naming that issue and one checked attachment. Ambiguous wording requires approval again. Allowing all Linear tools alone never grants upload permission. Show the reference, format, size and intended issue. Keep the approval or refusal in chat.

Both AIs can see images as context. Embedding one in Linear also requires a separate file transfer. Only the current message’s checked PNG or exact UTF-8 text or Markdown may go. A document’s extracted text cannot establish what else its original file contains. Never accept a path, bytes or an upload address from the model.

Use the selected profile’s Linear server to prepare a short-lived upload after approval. Record the transfer before requesting the address. Check the destination, headers, size and matching asset path, refuse redirects and send only the approved bytes. Return the asset link after success. Creating the comment still uses the connection’s existing permissions. Never retry an uncertain write.

Claude uses an in-process SDK tool and the selected Claude Code connection. The pinned SDK exposes the subprocess request at runtime. If it cannot prepare an upload through that connection, stop. Never send the signed address or headers to the model. A missing or declined upload cannot turn into a caption-only fallback.

See `apps/core/src/lib/server/ai/linear-upload.ts`, `claude-sdk.ts` and `apps/core/test/chat-driver.test.ts`.
