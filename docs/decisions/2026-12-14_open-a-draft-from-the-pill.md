# Open a draft from Ask Uuli

Decision (2026-12-14, @joshxpierce). Ask Uuli can open a draft in another app when the user clicks its name. An explicit request to put content in Messages for named people can open the matching conversation directly. The user always presses Send in the destination.

A user can point at a schedule in one window and ask for the details in a WhatsApp group. The app in front may have nothing to do with the destination. A message box that was open earlier could belong to someone else.

Only the live question can supply the destination and recipient names. With Messages and chats on, Uuli compares those names on this Mac with Contacts and the full membership of existing threads. A single exact match opens Messages. A dictated pair can also match one added or dropped doubled letter in one name when the other name is exact. Several matches or a typed spelling difference need a choice in the pill. A missing match leaves the draft in the pill. No message history goes into matching.

Uuli asks Messages to open the local conversation identifier. It can place a picture or text only in an empty entry field when it verifies the active thread. A picture uses the clipboard and Messages’ Paste menu. For a caption, Uuli waits for the caret to settle after the picture, verifies the conversation again and pastes plain text once. It checks the resulting words and length. If it cannot verify both parts, the user can copy the caption separately. For a unique unnamed pair, Uuli can also verify both participant buttons against the window title and the matched contacts. It can focus the empty editor in that verified window. If verification fails, the draft stays in the pill. Uuli never substitutes a new message for a matched chat. It stops if the user moves on and never retries a write.

Only the live question can suggest an app. The draft call gets the request, the covered pictures and their guarded text if included, and the applicable writing rules. It has no tools. The user can edit the body and pick another app. The pill checks the final text for secrets before the handoff.

For a picture, the AI can point to one rectangle in one supplied image. The Mac applies the same privacy masks and crops those pixels without any drawing. The outline and preview let the user check the selection and add an optional caption. The source is removed with the answer. The crop stays with the draft and can be removed or copied. A failed crop never substitutes the whole window.

Email and manually chosen Messages drafts without a matched chat use the Mac's compose services for text or a picture. For other apps the user can copy the picture and paste it themselves. Slack and WhatsApp open by fixed bundle ID. The draft stays with the user while they pick a group, channel or conversation. Place draft requires a second click with an empty, focused editor in that app. It requests an accessibility edit, checks the result and never retries an uncertain write. Copy stays available. No arbitrary links, simulated keystrokes or sends.

Code in `apps/core/src/lib/server/pill.ts`, `overlay.ts`, `apps/core/src/routes/pill/` and `apps/desktop/src-tauri/src/pill/compose.m`.
