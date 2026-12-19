Decision (2026-12-18, @joshxpierce) to let daily Mac Dev use a Keychain token for one approved destination. Save it from Settings or a private card. Ask each time by default. A chat can have access in its current folder, or the user can choose a folder and optionally its descendants. A chat override wins, then the nearest matching folder. A change of access invalidates pending use. Removal stops access in Uuli. The provider still controls revocation.

A project may need private packages or a service account without giving the shell, every chat or the model all the credentials on the Mac. Store only metadata in Uuli. Record approval decisions and record each outgoing request before sending. Never put the token in a tool argument or approval history.

With connected tools and file changes enabled, allow a GET to the exact approved public HTTPS endpoint selected by URL or by an unambiguous name in the chat’s scope. Refuse redirects. Treat returned JSON as untrusted and fence it before sharing. For npm ci, the app can download locked packages from approved npm registry addresses, verify integrity and populate the isolated npm cache. Import only the exact registry entry from the user's npm configuration by explicit choice. Leave the original alone. For each locked tarball, allow up to three public HTTPS redirects in 20 seconds. Send the token only on the first request. Check and record each host separately, keep signed links out of logs and require the SHA-512 digest before caching.

Only the daily Mac app uses the Dev project service in Keychain. Other Dev secrets remain in memory. Tests and scratch copies keep all secrets in memory. Older temporary grants require a new confirmation before saving the token in Keychain. Keep any package scope limits on those grants.

For other CLIs, bind the token to an executable and credential variable. Require a separate one-time Mac command approval for the exact arguments and folder. The tool and its children can use the token with the user's Mac access. Withhold their output from the model.

See `apps/core/src/lib/server/credentials.ts`, `live/credential-use.ts`, `ai/credential-request.ts` and `live/mac-command.ts`.
