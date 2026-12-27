# Building from chat on a paired phone

This is the mobile follow-up list for the desktop preview. Check it after each desktop testing round. Pairing, device permissions, direct connections, relay transport and the wire protocol stay unchanged for the first two phases.

## Phase 1 · Starting work

| Desktop change                                                                                                 | What to verify or build on the phone                                                                                                                                                                                                                                       |
| -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Home has editable examples and an optional project. Desktop resolves suggestions locally.                      | Keep the prompt editable. Only link the project the person selected. Resolve its opaque ID on the host before sending. Preserve typing and attachments if a link fails. Never send the host’s project library to an AI to resolve a name.                                  |
| An ordinary chat can propose a new local project, an existing Git project or a copy based on a specific draft. | Desktop review remains required for a missing project or a required copy. Both phone review paths must refuse to reduce that proposal to a plain handoff. Keep compatible chat-only actions available. On mobile show an explicit way to open the desktop decision.        |
| One approval binds the project, optional draft, workers, provider settings and requested permissions.          | Model the exact reviewed selection. Show the revision, which AI gets the brief, what files it can edit, checks and any change back to Ask me. On retry or reconnect, reread the card and detect decisions already made on another device. Never repeat an approved launch. |
| A manual review suggests a separate copy if the user has no preference.                                        | Respect saved folder and chat choices. Verify session resumption, explicit direct work and missing repositories. Automatic work keeps its independent scope check.                                                                                                         |

Trace from `apps/core/src/lib/server/remote/bridge.ts`, `reviews.ts` and `workspace.ts` into `workflows/proposals.ts`, `live/start-chats.ts`, `live/mode.ts` and `projects.ts`. Keep a single host authority for the decision.

## Phase 2 · Results and versions

| Desktop change                                                                                                                                                     | What to verify or build on the phone                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Complete HTML and SVG blocks live in the chat. The desktop groups versions by title within that chat. A restore records a current version ID in the message trail. | The phone still shows original message text. Add a current-version indicator and history lookup. After restore, the next request must refer to the selected version. Test identical titles, deleted lines and history truncation. Never run provider HTML in a privileged web view.           |
| Saved drafts use the existing file journal and its retention period. Creation, export and restoration resolve IDs under the original chat.                         | Show expiry and unavailable states. On a conflicting edit ask to reload. Distinguish saving on the desktop from downloading to a phone. Require confirmation of each destination. Test original and alternate versions after restart.                                                         |
| Promoting a version seeds a local project and keeps the conversation.                                                                                              | Show the exact revision and destination, verify the chat is still eligible, and refresh project and mode state on both clients. Verify a rejected change leaves the conversation usable.                                                                                                      |
| The parent shows files and working copies from reviewed worker results.                                                                                            | Add explicit media requests using bounded transfers and visibility checks at read time. Bind results to the parent, worker attempt and file revision. Avoid broadcasting source, diffs and host paths with ordinary messages or push notifications. Keep desktop file actions on the desktop. |

Trace from `server/remote/media.ts` and `server/remote/companion.ts` to `server/creations.ts`, `server/inline-creations.ts`, `server/workflows/results.ts` and the chat result routes. These desktop routes do not grant a paired device extra file access.

## Home and streaming follow-up

- Learn Uuli keeps lesson checks and visibility on each device. If mobile adds lessons, keep the same lesson IDs, hide the section on the last check and offer a way to restore it without losing progress. Desktop sends no lesson state over the bridge.

- Apply the same presentation to partial replies on the phone. Show prose and a loading card for a file, including after reconnect and while the completed document awaits a final answer. Keep the source available to the finished draft. Never run a partial preview. The desktop still receives the original stream.
- Learn Uuli uses local examples with no AI call. A lesson can fill an empty composer without attaching a project, granting access or sending a message. Keep this behavior and preserve any existing draft on a phone. Use a phone-sized layout for the examples.

## Phase 3 · Pick up existing work

- Desktop Home links to the original chat and saved artifact by ID. A provider session opens an editable message with an inspectable, removable reference. The reference identifies the reviewed version. Opening it never submits a request. Recheck access when reading it. A replaced session needs a new selection. Keep provider paths, titles and references out of push notifications.
- For a Uuli working copy, return to the owner chat. Keep branch, revision, missing-folder recovery and the file checklist on desktop until mobile can present the same review. New copies can include explicitly selected on-disk text edits. They do not reproduce the staging area. Never substitute direct writes for unavailable isolation.
- Desktop asks which earlier saved page to use when carrying progress into a revised page in the same chat. The original stays independent. If the phone writes while the review is open, refresh the choice before copying. Existing phone clients can access the newly saved copy through normal artifact sync. They cannot authorize this new desktop operation. Test on both transports with renamed versions and stable storage keys.
- In My Artifacts, group saved versions by chat and `familyId ?? id`. Older peers can omit this optional field. Keep progress creates a link even across title changes. Save separately starts a distinct entry. Never infer links from similar names. Open rechecks the newest saved version. An explicit history choice or version link must still target its exact ID. Keep unsent edits with their original page when returning to the library, refreshing or reconnecting. Verify that saving another version on desktop while the phone is open needs no app restart.

## Phase 4 · Controls and interruptions

- Expanded controls and pins are local display preferences. Keep the active mode and nondefault choices visible. A pin conveys no access. A suggested reviewer prepares an editable mention and must resolve to an available reviewer before sending.
- The desktop and HUD can suggest the existing session choice after repeated one-time approvals of the same eligible Git inspection. Phone approval options and scopes stay unchanged. Never infer consent from the hint. Verify changes of checkout, login, agent, mode and session, as well as replies racing across devices.
- A collapsed group of other chats’ requests is a display choice only. The existing queue stays authoritative. On phone reconnect, remove answered requests and keep unresolved ones actionable.

- Home now offers three editable starts or up to two recent destinations. Provider history alone only reorders the starts. On mobile, verify that a chat and its artifact family do not take both places and that private sessions stay hidden.
- Tasks and Your Day are direct destinations. Check that reviewing a request from Home preserves any draft answer when collapsed and clears on resolution from another device. The composer cog changes discoverability only. No new permissions or transport changes.

## Before changing mobile

- Run the same journey over direct and relay connections with an older and a current client. Include one named agent and one explicit provider, model, reasoning and mode.
- Approve on one device while a second holds a stale card. Disconnect between approval and acknowledgement. Verify one project, one run and no second grant.
- Check a private or archived chat, a revoked device, a stale file and an unavailable host. Confirm private text and paths stay out of notifications.
- Record further differences at the desktop checkpoints for picking up existing work, remembered permissions and alternatives. Revisit the phone UI once the desktop behavior is settled.
