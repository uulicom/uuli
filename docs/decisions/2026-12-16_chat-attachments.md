# Attach images and files to a chat

Decision (2026-12-16, owner): Paste files or choose them in Home or a chat. Show them above the message and put a numbered reference at the cursor. The attachment row controls what goes. Send the files with that message only.

A reference makes it possible to compare two pictures or point to a file in the middle of a question. Claude and Codex receive the pictures separately, so the prompt maps the references to the images in order. Documents contribute extracted text. All attached material is untrusted context. It confers no permission to act.

With full text enabled, check the text and locally recognized image words before the chat is saved. Hold the whole request if a credential is detected. Send checked images and fenced document text through the chat gate. Delete temporary files when the request ends. Only the message with its references goes into chat history. Draft attachments stay in the current window.

See `apps/core/src/lib/chats/Attachments.svelte` and `apps/core/src/lib/server/chat-attachments.ts`.
