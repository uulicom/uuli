# Optional diagnostics

Decision (2026-12-22, Uuli team). A person can opt in to automatic failure reports in setup or Settings. Performance reports need separate permission. Sending one error from a chat grants permission for that report alone. Private mode pauses sharing. Exporting a ZIP stays local.

A reference can help support find a failure without seeing chat text, files or a person's account. Reports contain only validated diagnostic events, device and release details, bounded numbers and codes. Use new identifiers inside each report and rotate the session at least daily. Never include names, paths, raw stack traces, prompts, hostnames or credentials.

Only official releases can send to telemetry.uuli.com. Record the release check and the report in What left this computer before each request. A missing ledger prevents the request. Let people inspect the last accepted report and clear it along with local history. Discard pending reports after seven days. Development tests use a loopback collector and synthetic data.

The exit is `telemetry` in `apps/core/src/lib/server/ai/telemetry-upload.ts`. Both ends enforce `apps/core/src/lib/server/telemetry-wire.ts`.

## Release preparation

Ordinary Dev launches and source builds have no release credentials. Dev smoke tests use a disposable runtime and an explicit loopback HTTP port in `UULI_TELEMETRY_URL`. The release workflow requires `UULI_RELEASE_TELEMETRY=true`. See [desktop drafts](../desktop-drafts.md) for provisioning.

Only a build of an exact main commit can stage its private frame names. Each build receives a masked upload credential scoped to version, build and platform. The verification step checks the Apple team on Mac or the Windows signature and exact publisher before the shell passes its credential to the core. Linux relies on installer verification. Treat any distributed binary as a possible source of its own scoped token. Revoke affected builds on the collector if needed.

Staging leaves new builds inactive. The publication workflow activates only the staged platforms attached to the matching published release. A release operator may explicitly activate a specific staged draft for approved pre-release testing. A missing signer, bad signature or absent credential leaves the normal launch handshake intact. Nothing in the activation job publishes a release.
