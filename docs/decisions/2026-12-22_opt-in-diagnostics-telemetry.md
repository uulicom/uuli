# Optional diagnostics

Decision (2026-12-22, Uuli team). A person can opt in to automatic failure reports in setup or Settings. Performance reports need separate permission. Sending one error from a chat grants permission for that report alone. Private mode pauses sharing. Exporting a ZIP stays local.

A reference can help support find a failure without seeing chat text, files or a person's account. Reports contain only validated diagnostic events, device and release details, bounded numbers and codes. Use new identifiers inside each report and rotate the session at least daily. Never include names, paths, raw stack traces, prompts, hostnames or credentials.

Only official releases can send to telemetry.uuli.com. Record the release check and the report in What left this computer before each request. A missing ledger prevents the request. Let people inspect the last accepted report and clear it along with local history. Discard pending reports after seven days. Development tests use a loopback collector and synthetic data.

The exit is `telemetry` in `apps/core/src/lib/server/ai/telemetry-upload.ts`. Both ends enforce `apps/core/src/lib/server/telemetry-wire.ts`.

## Release preparation

The Mac workflow defaults to disabled. Keep `UULI_RELEASE_TELEMETRY` unset until the collector, private storage, retention policy, rate limits, credentials and publication permissions are ready. Local builds and ordinary Dev launches have no release credentials. For a synthetic Dev smoke test, set `UULI_TELEMETRY_URL` to an explicit loopback HTTP port before starting a disposable Dev runtime. It uses only a fixture identity.

For a Mac release, configure the repository variable `UULI_MAC_TEAM_ID`, protected secrets `UULI_TELEMETRY_MASTER_KEY` and `CI_PUBLISH_TOKEN`, and the existing private symbols recipient. Restrict access to the trusted release workflows, main and protected release tags. Set the repository variable `UULI_RELEASE_TELEMETRY` to `true` before building a new draft. The build job derives a masked token specific to that version, commit and platform before dependency installation. It skips the Cargo cache for these builds. Only the compiled shell needs the scoped token. Treat any distributed binary as a possible source of its own scoped token. Revoke affected builds on the collector if needed.

CI stages a private map with collection inactive. Publication activates the exact previously staged release. A draft alone cannot activate uploads. A missing signer, bad signature or absent credential leaves the normal launch handshake intact. Nothing in the activation job publishes a release.

The repository currently automates Mac releases only. Windows and Linux packaging automation should use the same three commands in `apps/desktop/scripts/telemetry-release.mjs` with platform `windows` or `linux`. Supply `VERSION` and the full lowercase commit in `UULI_BUILD_SHA`. During `derive`, use the lowercase SHA-256 certificate thumbprint as `UULI_TELEMETRY_SIGNER` on Windows. Linux relies on package verification. Pass the resulting token and short build ID only to the Rust compile step via `UULI_TELEMETRY_BUILD_TOKEN` and `UULI_TELEMETRY_BUILD` along with `UULI_TELEMETRY_VERSION`, `UULI_TELEMETRY_PLATFORM` and the signer. Use `stage` with the private directory containing the matching symbols manifest and maps. Run `activate` only on publication of the matching tag. The collector rejects a revoked release.

The private index contains Rust source names and unambiguous JavaScript source names. For bundles with multiple sources, use the bundle name, generated line and column with the retained private source map in `apps/desktop/scripts/symbols.ts`. Neither the raw maps nor source contents go into the registration body.
