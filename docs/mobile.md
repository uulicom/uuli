# Private desktop pairing check

This desktop draft has no invitation in Home or Settings. Pairing is off by default. The phone build is separate and stays private. Only a human maintainer can publish a desktop release.

## Protocol compatibility

Update both endpoints together. Protocol v4 uses [RFC 8439 ChaCha20-Poly1305](https://www.rfc-editor.org/rfc/rfc8439#section-2.8) for sessions, one-use envelopes and attachments. The signature context, key derivation labels, frame headers and pairing verification bind the new version. Pair again after upgrading from v1, v2 or v3. The new client creates a fresh identity and requires a new relay sign-in. There is no cipher fallback.

The phone generates a fresh [ETSI TS 103 744 V1.2.2](https://www.etsi.org/deliver/etsi_ts/103700_103799/103744/01.02.02_60/ts_103744v010202p.pdf) hybrid key pair for every connection. The desktop encapsulates to it. The signed transcript includes the X25519 and ML-KEM-768 exchange, and HKDF-SHA-256 binds both directional keys to that transcript. Both endpoints require the same signed suite. We use clause 8.2.1 for live sessions and 8.2.2 for isolated offline tests. CatKDF takes X25519 first and ML-KEM-768 second, with no PSK or label. The context hashes the length-prefixed purpose and suite, initiator shares and responder shares in that order. Each device signs the same versioned bytes with Ed25519 and [ML-DSA-65](https://csrc.nist.gov/pubs/fips/204/final). Verify both signatures on enrollment, handshakes and application requests. This combination and the message protocol are Uuli-specific.

A QR carries public key fingerprints, a short-lived random 256-bit secret and routing information. Keep it private. The first scanned greeting uses that secret and a fresh 32-byte salt. Verify the full keys in the signed reply against the fingerprints. Directory pairing, replies and subsequent connection envelopes use X25519 and ML-KEM-768 with a separate purpose and recipient key. Always compare both codes. Relay bearer tokens still use classical signatures. The relay sees routing metadata. Keep offline delivery off in desktop profiles. The isolated offline tests use a separate hybrid recipient key learned inside an authenticated session.

A desktop profile accepts ten phones. At capacity it stops issuing invitations and displays an unlink option. Confirm a trusted phone still reconnects and removing one test phone restores the pairing action.

Each session direction has its own key and increasing counter. Each envelope and attachment gets a fresh single-use key. A retried upload reuses the already encrypted bytes. Finish transfers before upgrading. Check the chat before resending anything interrupted. After pairing on v4, restart both apps and verify they reconnect.

## Test Dev first

1. Run Uuli Dev and Tailscale inside the same operating system. A Windows or Linux virtual machine needs its own Tailscale connection. Leave the host and guest awake.
2. Open the desktop pairing window with Command-Shift-L on macOS or Ctrl-Shift-L on Windows or Linux.
3. Select Uuli Dev on the phone. For another computer or VM, use the plus button to add a unique name and choose the desktop version.
4. Tap Scan QR code in Uuli. Check the six digits on both devices, then confirm on the desktop. Never share a live pairing code.
5. Check that the expected chat list appears. Send a new test question, wait for its answer, then reopen the phone app and verify the same instance reconnects.
6. Check each additional pairing separately. Switching stops the previous connection. The phone stores a separate identity and trust record for each instance.
7. Open the desktop shortcut again to unlink a phone or turn off access. Entering Private Mode also turns off access.

## Check modes and projects

In a chat with a supported provider on Mac Dev, tap the mode under the model. Check Plan, Ask me, Accept edits, Approve for me and Auto. Review the scope before choosing an automatic mode. Reopen the chat to verify the saved choice. The host determines which modes are available.

Tap Link project. Search for a registered project or choose New project. In an automatic mode, confirm the switch to Ask me first. Verify that the project name appears on both devices. To configure a new chat before sending anything, choose its agent and folder, then tap Mode or Project and confirm Create chat. The unsent message stays on the phone.

## Check installed Uuli

1. Open the same shortcut in installed Uuli. On a fresh profile, verify that opening the window alone leaves both connections off.
2. For direct access, select Connect with Tailscale. On the phone choose Tailscale and the regular Uuli instance. Scan the code and confirm the matching digits on the desktop.
3. To test relay access independently, select Uuli relay on both devices. Sign in with the same email and a separate code on each device. Scan the relay pairing code and confirm the matching digits on the desktop.
4. Leave the computer awake. Check that each connection shows the regular history and receives a reply. Restart Uuli and verify that enabled connections resume.
5. Unlink a phone in one tab and check that the other connection still works. Enter Private Mode and verify that both paths stay off after leaving it.

## Test the staging relay

In daily Dev press Command-Shift-L on Mac or Ctrl-Shift-L on Windows or Linux. Select Staging. Use the same email in Uuli Dev on the phone and on the desktop. Request and enter a separate code on each device. Scan the desktop QR code, then compare and confirm the pairing digits on the computer. Leave the computer awake. The original Tailscale pairings have separate keys and stay available. Turn off staging in its own tab or enter Private Mode to turn off both.

Run `./scripts/relay-tail.command` from the checkout on your Mac to watch new staging traffic. Open the phone app or send a message. Arrows show traffic into and out of this Mac. Byte counts are WebSocket payload or HTTP body sizes. The indented lines describe local actions. A completed request measures desktop handling time. A sent frame means the Mac handed it to the socket. An entire turn can span several requests and updates.

Control-C stops the tail. It writes through an owner-only named pipe while open. It keeps no history and excludes message contents, attachments, identifiers and credentials. Direct connections use a separate path.

For a connection opened before this change, run `./scripts/relay-tail.command --actions`. It reads the last five phone actions and follows new ones from local diagnostics. These summaries cover both direct and relay connections. They only show time, operation and outcome.

## Desktop checks

Daily Dev binds to the verified Tailscale IPv4 address on port 4615. Installed Uuli uses 4614. The main desktop service stays on loopback. There is no LAN fallback, Uuli account sign-in, push service or offline delivery in the direct setup. If the tunnel is down, reconnect Tailscale and reopen pairing. A guest firewall or tailnet access rule may need to allow the selected phone to reach only the guest's Tailscale port.

Check the desktop route, storage, privacy and transport in the worktree.

```sh
node --experimental-test-module-mocks --test apps/core/test/remote.test.ts apps/core/test/remote-direct.test.ts apps/core/test/platform.test.ts packages/platform/test/tailscale.test.ts
npm run test -w @uuli/remote-protocol
npm run check-types -w @uuli/core
npm run build -w @uuli/core
```

Test the guest operating systems on their own devices before enabling guest builds. A Mac test does not validate a guest credential store, firewall or Tailscale installation. Keep installed Uuli separate until the desktop build has been reviewed.
