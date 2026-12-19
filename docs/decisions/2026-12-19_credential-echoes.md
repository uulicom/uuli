# Keep the credentials used for a request out of its reply

Decision (2026-12-19, owner). Pass saved variables to the approved tool or service at execution. Use those same values to check the reply locally. Never put them in the model prompt or tool transcript. A successful authorization does not authorize showing credentials.

The connected CLI runner masks known values and common encoded forms before returning output, even for errors. It withholds incomplete output. A service read rejects responses that echo the token. Keep matching local to that call so simultaneous accounts and rotations stay separate. Check unknown secrets separately and keep the normal outbound gate.

This protects the results Uuli handles. A provider's own shell, an untrusted program transforming a value, or an independently configured service can act outside that path.

See `apps/core/src/lib/server/credential-output.ts`, `live/box.ts`, `live/cli-output.ts` and `ai/credential-request.ts`.
