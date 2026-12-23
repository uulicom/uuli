# Optional diagnostics

Decision (2026-12-22, Uuli team). A person can opt in to automatic failure reports in setup or Settings. Performance reports need separate permission. Sending one error from a chat grants permission for that report alone. Private mode pauses sharing. Exporting a ZIP stays local.

A reference can help support find a failure without seeing chat text, files or a person's account. Reports contain only validated diagnostic events, device and release details, bounded numbers and codes. Use new identifiers inside each report and rotate the session at least daily. Never include names, paths, raw stack traces, prompts, hostnames or credentials.

Only official releases can send to telemetry.uuli.com. Record the release check and the report in What left this computer before each request. A missing ledger prevents the request. Let people inspect the last accepted report and clear it along with local history. Discard pending reports after seven days. Development tests use a loopback collector and synthetic data.

The exit is `telemetry` in `apps/core/src/lib/server/ai/telemetry-upload.ts`. Both ends enforce `apps/core/src/lib/server/telemetry-wire.ts`.
