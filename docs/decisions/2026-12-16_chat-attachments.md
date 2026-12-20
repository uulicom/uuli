# Attach images and files to a chat

Decision (2026-12-20, owner): Paste, choose or drop files on Home or in a chat. Dropping files adds them to the draft and preserves selected text. Show them above the message and put a numbered reference at the cursor. The attachment row controls what goes. Send the files with that message. Keep the checked representation on this Mac for follow-up questions in that chat until it is deleted.

A reference makes it possible to compare two pictures or point to a file in the middle of a question. Claude, Codex and Grok receive the pictures separately, so the prompt maps the references to the images in order. Documents contribute extracted text. All attached material is untrusted context. It confers no permission to act.

Limit attachments to 48 MiB per message before and after image conversion. Check image sizes and counts for the selected AI. Estimate space again once the conversation and recalled context are included. The CLI can select a model at launch, so this estimate cannot guarantee the provider will accept a batch. Ask for fewer files when it is too large.

With full text enabled, check the text and locally recognized image words before the chat is saved. Hold the whole request if a credential is detected. Send checked images and fenced document text through the chat gate. Delete temporary files when the request ends. Only the message with its references goes into chat history. Store extracted document text or cleaned image pixels and recognized text separately, tied to the message. Recheck access and content on each read. Exclude copies from general search and service uploads. Existing references without copies need reattachment for verification.

Continue edits, arithmetic and hypothetical changes from the conversation. New evidence and corrections take priority. A saved attachment describes the time of upload. Verify current or conflicting facts and consequential actions against the relevant source. Draft attachments stay in the current window.

See `apps/core/src/lib/chats/Attachments.svelte` and `apps/core/src/lib/server/chat-attachments.ts`.
