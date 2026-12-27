# Remote protocol

`api.ts` is the native transport and app boundary. `crypto.ts` handles Ed25519 and ML-DSA-65 signed JSON, invitation and hybrid boxes, session keys and encrypted media. `client.ts` owns pairing and sessions. `relay.ts` holds the account and blob HTTP calls.

Run `npm test -w @uuli/remote-protocol`. Keep the Rust interoperability vectors in step with any wire change. See the [phone decision](../../docs/decisions/2026-12-23_link-a-phone.md).

- `test/CLAUDE.md`. Wire, session, signature and transport tests.
  A direct desktop can advertise upload parts in its ready packet. Use a pinned PUT with a 48 KiB encrypted range and an upload ID. Only the last range may be shorter. Keep the same ciphertext and upload ID until completion and count only confirmed bytes. Never automatically replay a chat.

`sync.ts` computes and validates changes to a paired phone's visible chats. Keep revisions inside the encrypted application messages.

- `artifacts.ts` exposes per-page reactive JSON keys inside saved HTML only. Each open view gets a new session. The host binds all requests to the saved version, sends only edits and checks for a changed revision while open.

- `workbench.ts` defines the live repository and terminal actions, including one-use challenges for dedicated starts. Never queue a write or play it again after reconnection.
