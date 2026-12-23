Decision (2026-12-22, Linux preview requested by Josh)

Build Uuli as a local Linux desktop preview with native RPM and Debian packages. Keep the [launch policy](2026-12-10_uuli-launches-mac-only.md) in place. The preview uses the existing core, permissions, send ledger and PGlite memory. It has no release feed.

A useful first reveal can come from the sources the user selects on Linux. The desktop may provide much less detail during the day. Take a sample only when an active app can be identified, and ask separately before collecting window titles. Leave a gap when the desktop cannot tell us. Never enable accessibility, take a screen capture or request remote control to fill it.

Use the same gate, ledger and client isolation for live turns. Linux can offer Grok Build in the managed mode of the [Grok decision](2026-12-12_grok-build-can-ask-uuli-for-context.md). Its [strict Linux sandbox](https://docs.grok.com/build/features/sandbox) must be available. Keep the read-only login link beside the profile because the temporary filesystem can be a different volume. Give the keyring bus to Uuli's own connection check. Keep the native command runner, elevated agent modes, GitHub publishing and expanded keychain access off.

Allow an approved code project to use isolated Git checkouts for a handoff. Validate the exact repository, branch, revision and operation, use a restricted process and keep the existing file review and Undo flow. Git uses [Landlock](https://docs.kernel.org/userspace-api/landlock.html) ABI 3 or later and [libseccomp](https://man7.org/linux/man-pages/man3/seccomp_rule_add.3.html). Stop the operation if either restriction fails. A successful checkout conveys no permission to run project code.

Private mode keeps search and the local reveal available. A working sign-in, the AI for new chats, additional connected profiles and permission to share text are separate choices. On first run, verify the selected chat login without saving a keyring entry or editing external client settings. Register MCP only on an explicit connection request. A failed send may offer another profile, but switching profiles never resends the message. A guest needs access to its instructions. Keep the draft when that permission is off.

See `packages/platform/src/capabilities.ts` and `docs/linux-preview.md`.
